#!/usr/bin/env node
// Finds the test leftovers in the container engine that are safe to remove, by the labels scripts/container-labels.mjs puts on every container,
// volume, network and image the test scripts create (#1619). A dry run unless --remove. It removes by id or name, one object at a time, and never prunes.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitBin } from "./git-bin.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX = "dev.podium.";
const ISSUE = "dev.podium.issue";
const WORKTREE = "dev.podium.worktree";
/** Objects of the maintainer's own Podium: never touched, whatever they carry. */
const PROTECTED = new Set(["podium", "podium-data"]);
/** The labels that hold a run's id, on everything one run makes. */
const RUN_LABELS = ["dev.podium.e2e", "dev.podium.test-db"];

const HELP = `Usage: node scripts/podman-sweep.mjs [--remove] [--engine podman]

Lists the containers, volumes, networks and images that carry a ${PREFIX}* label (the issue, branch and worktree a test script made them
for) and says which are removable. It is a dry run: nothing is removed unless --remove is given.

An object is removable when
  - its ${WORKTREE} label is not in \`git worktree list\`, or
  - no run is going (no labelled container is running), it is not running itself, and its ${ISSUE} issue is closed on GitHub
    (\`gh issue view\`; an issue it cannot read, or "none", counts as open).
An object with no ${PREFIX}* label, or only the older run label (${PREFIX}e2e, ${PREFIX}test-db), is reported as unknown and never removed.
An object is kept when it is running, when it belongs to a run that has a running container, when its worktree path still exists on disk
though this checkout does not list it (another clone), and when its worktree exists and its issue is open or unknown. \`podium\` and \`podium-data\` are never touched. Removal is by id or
name, one object at a time (rm -f -v, volume rm -f, network rm -f, rmi); there is no prune.

  --remove          remove what is listed as removable
  --engine NAME     the engine command (default podman, or $CONTAINER_ENGINE); only podman's JSON and label output is read`;

/** The objects as one list of { type, id, name, labels, running } from what \`<engine> ... --format json\` printed for one kind. */
export function normalize(type, rows) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map((r) => {
    const id = r.Id ?? r.ID ?? r.id ?? r.Name ?? r.name;
    const name = type === "container" || type === "image" ? (r.Names ?? r.Name ?? [])[0] ?? (Array.isArray(r.Names) ? undefined : r.Names) ?? id : (r.Name ?? r.name ?? id);
    return { type, id, name: name ?? id, labels: r.Labels ?? r.labels ?? r.Config?.Labels ?? {}, running: type === "container" && String(r.State ?? "").toLowerCase() === "running" };
  });
}

/** The set of paths in \`git worktree list --porcelain\`. */
export function parseWorktrees(text) {
  return new Set(String(text).split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length).trim()));
}

/** The engine arguments that remove one object, by id or name. */
export function removeCommand(o) {
  if (o.type === "container") return ["rm", "-f", "-v", o.id];
  if (o.type === "volume") return ["volume", "rm", "-f", o.name];
  if (o.type === "network") return ["network", "rm", "-f", o.name];
  return ["rmi", o.id];
}

/**
 * Sorts the objects into remove, keep and unknown. `worktrees` is a Set of paths, `issueStates` a Map from an issue number to "OPEN", "CLOSED" or
 * anything else (unknown); an issue not in the map is unknown, and so is "none".
 */
export function planSweep({ objects, worktrees, issueStates, exists = (/** @type {string} */ _path) => false }) {
  const remove = [];
  const keep = [];
  const unknown = [];
  const runGoing = objects.some((o) => o.type === "container" && o.running && Object.keys(o.labels).some((k) => k.startsWith(PREFIX)));
  // The run ids of containers that are running: a volume or network of the same run is in use, whatever worktree it names.
  const runningRuns = new Set(objects.filter((o) => o.type === "container" && o.running).flatMap((o) => RUN_LABELS.map((k) => o.labels?.[k]).filter(Boolean)));
  for (const o of objects) {
    const labels = o.labels ?? {};
    if (PROTECTED.has(o.name)) {
      keep.push({ ...o, reason: "the maintainer's own Podium" });
    } else if (!labels[ISSUE] || !labels[WORKTREE]) {
      unknown.push({ ...o, reason: Object.keys(labels).some((k) => k.startsWith(PREFIX)) ? "only the older run label, so its owner cannot be proved" : "no dev.podium.* label" });
    } else if (o.running) {
      keep.push({ ...o, reason: "running now" });
    } else if (RUN_LABELS.some((k) => labels[k] && runningRuns.has(labels[k]))) {
      keep.push({ ...o, reason: "part of a run that is going" });
    } else if (!worktrees.has(labels[WORKTREE]) && exists(labels[WORKTREE])) {
      keep.push({ ...o, reason: `its worktree ${labels[WORKTREE]} exists on disk (another clone's), though this checkout does not list it` });
    } else if (!worktrees.has(labels[WORKTREE])) {
      remove.push({ ...o, reason: `its worktree ${labels[WORKTREE]} is not in git worktree list` });
    } else if (!runGoing && !o.running && /^\d+$/.test(labels[ISSUE]) && String(issueStates.get(labels[ISSUE])).toUpperCase() === "CLOSED") {
      remove.push({ ...o, reason: `no run is going and issue ${labels[ISSUE]} is closed` });
    } else {
      keep.push({ ...o, reason: o.running ? "running in a worktree that still exists" : "its worktree still exists and its issue is open or unknown" });
    }
  }
  return { remove, keep, unknown };
}

const defaultExec = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", cwd: ROOT });

const json = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed`);
  const text = r.stdout.trim();
  if (!text) return [];
  try {
    return JSON.parse(text);
  } catch {
    // Docker prints one JSON object per line, not one array.
    return text.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
};

/** Everything the engine holds, as normalized objects. Image labels come from `image inspect` when the list has none. */
function listObjects(engine, exec) {
  const lists = [
    ["container", ["ps", "-a", "--format", "json"]],
    ["volume", ["volume", "ls", "--format", "json"]],
    ["network", ["network", "ls", "--format", "json"]],
    ["image", ["images", "--format", "json"]],
  ];
  const objects = [];
  for (const [type, args] of lists) {
    const rows = json(exec(engine, args), `${engine} ${args.join(" ")}`);
    if (type === "image" && rows.length && rows.every((r) => !("Labels" in r))) {
      const inspected = json(exec(engine, ["image", "inspect", "--format", "json", ...rows.map((r) => r.Id ?? r.ID)]), `${engine} image inspect`);
      const byId = new Map(inspected.map((i) => [i.Id, i.Labels ?? i.Config?.Labels ?? {}]));
      for (const r of rows) r.Labels = byId.get(r.Id ?? r.ID) ?? {};
    }
    objects.push(...normalize(type, rows));
  }
  return objects;
}

/** The state of each issue a labelled object names, read with gh; a failure or an odd answer is "unknown". */
function readIssueStates(objects, exec) {
  const states = new Map();
  for (const o of objects) {
    const n = o.labels?.[ISSUE];
    if (!n || !/^\d+$/.test(n) || states.has(n)) continue;
    const r = exec("gh", ["issue", "view", n, "--json", "state", "-q", ".state"]);
    states.set(n, r.status === 0 ? r.stdout.trim() : "unknown");
  }
  return states;
}

/** The command. Returns the exit code. */
export function run(argv, { out = (s) => void process.stdout.write(`${s}\n`), exec = defaultExec, env = process.env, git = "" } = {}) {
  let doRemove = false;
  let engine = env.CONTAINER_ENGINE || "podman";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(HELP);
      return 0;
    }
    if (a === "--remove") doRemove = true;
    else if (a === "--engine" && argv[i + 1]) engine = argv[++i];
    else throw new Error(`unknown argument "${a}" (see --help)`);
  }
  const wt = exec(git || gitBin(), ["worktree", "list", "--porcelain"]);
  if (wt.status !== 0) throw new Error("git worktree list failed, so no worktree can be told gone");
  const worktrees = parseWorktrees(wt.stdout);
  const objects = listObjects(engine, exec);
  const plan = planSweep({ objects, worktrees, exists: existsSync, issueStates:readIssueStates(objects.filter((o) => o.labels?.[WORKTREE] && worktrees.has(o.labels[WORKTREE])), exec) });
  const row = (verb, o) => out(`${verb.padEnd(14)}${o.type.padEnd(11)}${String(o.name).padEnd(44)}${o.reason}`);
  for (const o of plan.remove) row(doRemove ? "removing" : "would remove", o);
  for (const o of plan.unknown) row("unknown", o);
  for (const o of plan.keep) row("keep", o);
  let failed = 0;
  if (doRemove) {
    // Containers first, so a volume or network is free when its turn comes; images last.
    const order = ["container", "network", "volume", "image"];
    for (const o of [...plan.remove].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))) {
      if (exec(engine, removeCommand(o)).status !== 0) {
        failed++;
        out(`could not remove ${o.type} ${o.name}`);
      }
    }
  }
  out(`${doRemove ? "removed" : "removable"}: ${plan.remove.length - failed}, kept: ${plan.keep.length}, unknown (never removed): ${plan.unknown.length}${doRemove ? "" : "; run with --remove to remove them"}`);
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`podman-sweep: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  }
}
