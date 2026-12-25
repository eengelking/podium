#!/usr/bin/env node
// Runs the Cypress container for scripts/e2e-up.sh, copies what it prints to a log, and stops it when it has printed nothing for too long (#1461). Cypress's own limits
// run in the browser or in Cypress's process, so a page that stopped running, or a Cypress that waits for an answer that is lost, has none that can end the run.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

/**
 * Seconds with nothing printed that count as a hang. The longest silence of a healthy run is the 60 s Cypress waits for a browser to connect before it says it tries
 * again (a constant of Cypress, so a slow machine does not stretch it); the longest test takes 31 s, and `testTimeout` in e2e/cypress.config.cjs ends a test before this does.
 */
export const HANG_S = 360;
/** The most one tick adds to the silence, so a machine that slept, or a watchdog that was held up, is not a hang. */
export const MAX_STEP_MS = 5000;
/** The exit code of a run that was stopped, as `timeout` has it. */
const HUNG = 124;
const TICK_MS = 1000;

const HELP = `Usage: node scripts/e2e-watchdog.mjs --engine E --container NAME --at FILE --log FILE --out DIR -- <command...>

Runs the command (the engine's "run" of the Cypress container NAME), prints what it prints and copies it to --log. When it prints nothing for
$E2E_HANG_S seconds (default ${HANG_S}) it writes what the container was doing to DIR/hang.txt, with a screenshot of the page in
DIR/screenshots/hang.png if the page still answers, stops that one container and says which spec and test the run was in, read from
--at (written by e2e/support/tasks.cjs). The time is counted a second at a time and not read from a clock, so a machine that slept is not a hang.

Exit code: the command's own, ${HUNG} for a run that was stopped, 2 for bad arguments.
`;

/** How long nothing has been printed. `tick` is called about once a second and says when the limit is reached. */
export class Silence {
  silentMs = 0;
  longestMs = 0;
  longestBefore = "";
  lastLine = "";
  #limitMs;
  #last;

  constructor(limitMs, now) {
    this.#limitMs = limitMs;
    this.#last = now;
  }

  tick(now) {
    this.silentMs += Math.min(Math.max(now - this.#last, 0), MAX_STEP_MS);
    this.#last = now;
    return this.silentMs >= this.#limitMs;
  }

  output(text) {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (this.silentMs > this.longestMs) {
      this.longestMs = this.silentMs;
      this.longestBefore = lines[0] ?? "";
    }
    this.silentMs = 0;
    this.lastLine = lines.at(-1) ?? this.lastLine;
  }
}

/** Where the run is: { spec, test?, ended? } from the file the specs' tasks write, or {} when no spec has started. */
export function readAt(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch {
    return {};
  }
}

export function hangMessage({ silentMs, at, lastLine }) {
  let where = "before the first spec";
  if (at.ended) where = `after ${at.spec} had ended`;
  else if (at.test) where = `in ${at.spec}, test "${at.test}" (the last one that started)`;
  else if (at.spec) where = `in ${at.spec}, before its first test`;
  return `the run hung: nothing was printed for ${Math.round(silentMs / 1000)} s. It stopped ${where}. The last line was: ${lastLine || "(none)"}`;
}

/** What the container is doing, for finding the cause: its processes, and what the browser's pages answer (e2e/support/hang-probe.cjs). Each question has a limit of its own. */
function examine(engine, container) {
  const ask = (args, timeout) => {
    const r = spawnSync(engine, ["exec", container, ...args], { encoding: "utf8", timeout, killSignal: "SIGKILL" });
    return `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `(${r.error.message})\n` : ""}`;
  };
  return `Processes:\n${ask(["ps", "-eo", "pid,ppid,stat,wchan:20,pcpu,etime,args"], 20_000)}\nPages:\n${ask(["node", "/e2e-src/support/hang-probe.cjs"], 60_000)}`;
}

function readOptions(argv, env) {
  const string = { type: "string" };
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { engine: string, container: string, at: string, log: string, out: string, help: { type: "boolean", short: "h" } } });
  if (values.help) return { help: true };
  for (const name of ["engine", "container", "at", "log", "out"]) if (!values[name]) throw new Error(`--${name} is needed`);
  if (positionals.length === 0) throw new Error("a command is needed after --");
  const limit = env.E2E_HANG_S || String(HANG_S);
  if (!/^[1-9]\d*$/.test(limit)) throw new Error(`E2E_HANG_S must be a whole number of seconds, 1 or more, not "${limit}"`);
  return { ...values, command: positionals, limitS: Number(limit) };
}

/** A shell's exit code for how a child ended: 128 and the signal when it was killed, 127 when it did not start ("close" then comes with a negative code). */
function shellCode(code, signal) {
  if (code === null) return 128 + constants.signals[signal];
  return code < 0 ? 127 : code;
}

/** Runs the command under the watch. Resolves to the exit code. */
function watch({ engine, container, at, log, out, command, limitS }) {
  const copy = openSync(log, "w");
  const silence = new Silence(limitS * 1000, performance.now());
  // stderr is the engine's own and goes straight through, as it did.
  const child = spawn(command[0], command.slice(1), { stdio: ["ignore", "pipe", "inherit"] });
  let message = "";

  const stop = () => {
    message = hangMessage({ silentMs: silence.silentMs, at: readAt(at), lastLine: silence.lastLine });
    process.stderr.write(`e2e: nothing was printed for ${limitS} s: looking at ${container}, then stopping it\n`);
    try {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "hang.txt"), `${message}\n\n`);
      appendFileSync(join(out, "hang.txt"), examine(engine, container));
    } catch (err) {
      process.stderr.write(`e2e: hang.txt could not be written: ${err.message}\n`);
    }
    spawnSync(engine, ["kill", container], { stdio: "ignore", timeout: 30_000, killSignal: "SIGKILL" });
    // The engine's client ends with its container. If the engine itself is stuck, the client is ended, and the script's teardown removes the container.
    setTimeout(() => { child.kill("SIGKILL"); child.stdout.destroy(); }, 10_000).unref();
  };

  const timer = setInterval(() => {
    if (!silence.tick(performance.now())) return;
    clearInterval(timer);
    stop();
  }, TICK_MS);

  child.stdout.on("data", (chunk) => {
    writeSync(copy, chunk);
    process.stdout.write(chunk);
    silence.output(chunk.toString("utf8"));
  });

  return new Promise((resolve) => {
    const end = (code) => {
      clearInterval(timer);
      closeSync(copy);
      if (message) process.stderr.write(`e2e: FAIL  ${message}\n`);
      else {
        const before = silence.longestBefore && `, before "${silence.longestBefore.slice(0, 120)}"`;
        process.stdout.write(`e2e: longest time with nothing printed: ${Math.round(silence.longestMs / 1000)} s of the ${limitS} s that count as a hang${before}\n`);
      }
      resolve(message ? HUNG : code);
    };
    child.on("error", (err) => process.stderr.write(`e2e: ${command[0]} could not be started: ${err.message}\n`));
    child.on("close", (code, signal) => end(shellCode(code, signal)));
  });
}

export async function main(argv, env = process.env) {
  let options;
  try {
    options = readOptions(argv, env);
  } catch (err) {
    process.stderr.write(`e2e-watchdog: ${err.message} (see --help)\n`);
    return 2;
  }
  if (options.help) { process.stdout.write(HELP); return 0; }
  return watch(options);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
