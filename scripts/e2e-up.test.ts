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
