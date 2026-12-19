// How the nightly starts (#1708). GitHub runs a `schedule:` trigger from the workflow file on the default branch (`main`), so a scheduled
// `nightly.yml` tested `development`'s code with `main`'s copy of the workflow, and went red whenever the two differed. The schedule now
// lives in a small trigger file that starts `nightly.yml` on `development`, so the run uses `development`'s copy. These checks hold the two
// files to that.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows");
const read = (file: string): string => readFileSync(join(WORKFLOWS, file), "utf8");
/** The workflow's lines with comments removed, so a comment that mentions `schedule:` does not count. */
const code = (file: string): string => read(file).split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");

describe("the nightly's trigger (#1708)", () => {
  it("nightly.yml has no schedule of its own, and can still be started by hand", () => {
    const nightly = code("nightly.yml");
    expect(nightly).not.toMatch(/^\s*schedule:/m);
    expect(nightly).not.toMatch(/^\s*- cron:/m);
    expect(nightly).toMatch(/^\s*workflow_dispatch:/m);
  });

  it("the trigger holds the schedule and starts nightly.yml on development", () => {
    const trigger = code("nightly-trigger.yml");
    expect(trigger).toMatch(/^\s*schedule:/m);
    expect(trigger).toMatch(/- cron: '0 6 \* \* \*'/);
    expect(trigger).toMatch(/gh workflow run nightly\.yml --ref development/);
  });

  it("the trigger may start a workflow and do nothing else", () => {
    const trigger = code("nightly-trigger.yml");
    expect(trigger).toMatch(/^permissions:\n\s+actions: write\n(?![ \t]+\w)/m);
    expect(trigger).not.toMatch(/actions\/checkout/);
  });
});
