// A container the test and e2e scripts start is removed with its volumes (#1296). The postgres and mariadb images declare a data VOLUME, so `rm -f` with no `-v` leaves one anonymous volume per
// container behind: about 150 piled up in a day of runs and filled a 100 GB podman disk. scripts/test-db.test.ts runs db-servers.sh against a fake engine and checks that no volume is left; e2e-up.sh
// needs a real engine and a built image to run, so this reads both scripts and holds every removal of a container to carry `-v`, in `remove_labelled` (the teardown and `down`) and in the two
// places that remove one by name.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
// Comments and `say "..."` messages are text: a message may print a command for a person to run, and does not run it.
const lines = (file: string): string[] => readFileSync(join(SCRIPTS, file), "utf8").split("\n").filter((l) => !l.trim().startsWith("#") && !l.trim().startsWith("say "));
/** The lines that remove a container through the engine: `$E rm ...` or `"$engine" rm ...`, not `volume rm` or `network rm`. */
const removals = (file: string, engine: RegExp): string[] => lines(file).filter((l) => engine.test(l));

describe("the scripts that start containers remove them with their volumes", () => {
  it("e2e-up.sh removes every container with `rm -f -v`: the labelled ones, the Cypress one and the server's", () => {
    const found = removals("e2e-up.sh", /\$E rm\b/);
    // remove_labelled, the kept run's Cypress container, and server_create's server container.
    expect(found).toHaveLength(3);
    for (const l of found) expect(l, l.trim()).toMatch(/\$E rm -f -v /);
  });

  it("db-servers.sh removes every container with `rm -f -v`", () => {
    const found = removals("db-servers.sh", /"\$engine" rm\b/);
    expect(found).toHaveLength(1);
    for (const l of found) expect(l, l.trim()).toMatch(/"\$engine" rm -f -v /);
  });

  it("starts a container that stays with `run -d` only in the places the removals above cover, so a new one is looked at", () => {
    // `run -d` makes a container that stays until it is removed; `run --rm` is removed by the engine, with its anonymous volumes.
    expect(lines("e2e-up.sh").filter((l) => /\$E run -d\b/.test(l))).toHaveLength(2);
    expect(lines("db-servers.sh").filter((l) => /"\$engine" run -d\b/.test(l))).toHaveLength(1);
  });
});

// A database whose entry has a dataTmpfs keeps its data folder in memory (#1621): e2e-up.sh mounts it as a tmpfs and makes no volume for it, and mounts a named volume otherwise.
describe("the e2e database's data folder", () => {
  it("is a tmpfs when the table gives one, and a named, labelled volume when it does not", () => {
    const text = lines("e2e-up.sh").join("\n");
    expect(text).toMatch(/if \[\[ -n "\$DB_DATA_TMPFS" \]\]; then\s+data_mount=\(--tmpfs "\$DB_DATA_DIR:\$DB_DATA_TMPFS"\)\s+else[\s\S]*?volume create --label "\$LABEL=\$RUN" "\$\{PODIUM_LABELS\[@\]\}" "\$DBV"[\s\S]*?data_mount=\(-v "\$DBV:\$DB_DATA_DIR"\)\s+fi/);
    expect(lines("e2e-up.sh").filter((l) => /\$E run -d --name "\$DBC"/.test(l))[0]).toContain('"${data_mount[@]}"');
  });
});

// With SQLite the database is a file in the server's /data, so /data is a tmpfs (#1621); with a database server it stays a named, labelled volume.
describe("the e2e server's /data", () => {
  it("is a tmpfs of mode 1777 for SQLite and a named, labelled volume otherwise", () => {
    const text = lines("e2e-up.sh").join("\n");
    expect(text).toMatch(/if \[\[ "\$DB_KIND" == sqlite && "\$\{E2E_KEEP:-0\}" != 1 \]\]; then\s+data_mount=\(--tmpfs "\/data:rw,size=1g,mode=1777"\)\s+else[\s\S]*?volume create --label "\$LABEL=\$RUN" "\$\{PODIUM_LABELS\[@\]\}" "\$VOL"[\s\S]*?data_mount=\(-v "\$VOL:\/data"\)/);
    expect(lines("e2e-up.sh").filter((l) => /\$E run -d --name "\$SRV"/.test(l))).toHaveLength(1);
    expect(text).toContain('"${data_mount[@]}" --entrypoint sh "$SERVER_IMAGE"');
  });
});

// A restart's cost that is not the database or the server's own start (#1623): the run waits on the server from inside one exec that polls every 25 ms, not a
// new exec and node every half second; the seed is an exec in the server's container, not a new container per restart; and both ends of the control channel poll
// their request and answer files often, because a restart waits on each.
describe("an e2e restart has no avoidable wait", () => {
  const text = (): string => lines("e2e-up.sh").join("\n");
  /** The body of a shell function: a one-line `name() { ...; }`, or from `name() {` to the first `}` at the start of a line. */
  const fn = (name: string): string =>
    (text().match(new RegExp(`^${name}\\(\\) \\{.*\\}$`, "m")) ?? text().match(new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m")))?.[0] ?? "";

  it("polls the health route in one node process every 25 ms, with a deadline", () => {
    expect(text()).toMatch(/setTimeout\(go, 25\)/);
    expect(text()).toMatch(/end = performance\.now\(\) \+ Number\(max\)/);
  });

  it("kills the server and waits for the new one in the same exec", () => {
    const up = fn("server_up");
    expect(up.match(/\$E exec\b/g)).toHaveLength(1);
    expect(up).toMatch(/kill -9 "\$p"/);
    expect(up).toMatch(/exec node -e "\$3" "\$4" 60000/);
    expect(up).toContain('"$HEALTH_POLL"');
  });

  it("waits from the Cypress container in one exec", () => {
    const wait = fn("client_wait");
    expect(wait.match(/\$E exec\b/g)).toHaveLength(1);
    expect(wait).toContain('node -e "$HEALTH_POLL"');
    expect(wait).not.toMatch(/\bfor\b|\bsleep\b/);
  });

  it("no wait loop on the server sleeps between execs any more", () => {
    for (const name of ["server_up", "server_wait", "server_fresh", "client_wait"]) expect(fn(name), name).not.toMatch(/sleep 0\.[1-9]/);
  });

  it("seeds with an exec in the server's container, which has the seed's files mounted", () => {
    expect(fn("server_seed")).toMatch(/\$E exec --env-file "\$WORK\/seed\.env" "\$SRV" node \/repo\/scripts\/e2e-seed\.mjs/);
    // Cypress's container is the only one the run starts with `run --rm`.
    expect(lines("e2e-up.sh").filter((l) => /\$E run --rm\b/.test(l))).toHaveLength(1);
    const create = fn("server_create");
    for (const mount of ['"$ROOT/scripts:/repo/scripts:ro"', '"$ROOT/plugin/core:/repo/plugin/core:ro"', '"$ROOT/package.json:/repo/package.json:ro"', '"$CTL:/ctl"']) expect(create).toContain(mount);
  });

  it("checks for a control request every 0.05 s, and Cypress for the answer every 25 ms", () => {
    expect(fn("controller")).toMatch(/sleep 0\.05\b/);
    expect(readFileSync(join(SCRIPTS, "..", "e2e/support/tasks.cjs"), "utf8")).toMatch(/await sleep\(25\);/);
  });
});

// `down` removes the e2e objects of every run on the machine, another session's running suite included. Nothing tells a person or an agent to use it to clear leftovers.
describe("no advice to run `down` to clear leftovers", () => {
  const text = (path: string): string => readFileSync(join(SCRIPTS, "..", path), "utf8");

  it("the kept-run message names this run's own objects and not `down`", () => {
    const kept = text("scripts/e2e-up.sh").split("\n").filter((l) => l.includes("say \"kept "));
    expect(kept).toHaveLength(1);
    expect(kept[0]).not.toMatch(/e2e-up\.sh down|e2e:down/);
    expect(kept[0]).toMatch(/\$E rm -f -v \$SRV/);
    expect(kept[0]).toMatch(/volume rm -f\$vols/);
    expect(kept[0]).toMatch(/network rm -f \$NET/);
  });

  it("the help warns about `down` and points to the sweep", () => {
    const help = text("scripts/e2e-up.sh").split("\n").filter((l) => /^ {2}down |^ {10}\S/.test(l)).join("\n");
    expect(help).toMatch(/another session's\s+suite that is running right now/);
    expect(help).toMatch(/podman-sweep\.mjs/);
  });

  it("the e2e coverage page does not list `npm run e2e:down` as the way to clean up", () => {
    expect(text("docs/e2e/COVERAGE.md")).not.toMatch(/npm run e2e:down/);
    expect(text("docs/e2e/COVERAGE.md")).toMatch(/node scripts\/podman-sweep\.mjs/);
  });
});
