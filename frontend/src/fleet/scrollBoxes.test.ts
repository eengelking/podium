// A screen-reader label (.vh) is position: absolute. Inside a box that scrolls and is not positioned it is not clipped by that box: it stays where it falls, far below the
// window, and makes the document taller (My reporters was about 2220 px in a 900 px window at 1440 px wide). jsdom lays nothing out, so this reads the rules; the height
// itself is asserted in e2e (messaging/my-reporters).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const sheet = (name: string) => readFileSync(resolve(process.cwd(), "src/fleet", name), "utf8");

/** The declarations of the first rule written for exactly this selector. */
function rule(file: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = sheet(file).match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  if (!m) throw new Error(`no rule for ${selector} in ${file}`);
  return m[1]!;
}

describe("a box that scrolls holds the screen-reader labels inside it", () => {
  it.each([
    ["admin/admin.css", ".adminv .apage"],
    ["admin/admin.css", ".adminv .tw2"],
    ["admin/admin.css", ".adminv .pm-gridwrap"],
    ["fleet.css", ".podium .kb-col-b"],
    ["fleet.css", ".podium .kb-none-list"],
    ["chat.css", ".ch-side"],
  ])("%s %s is positioned", (file, selector) => {
    const body = rule(file, selector);
    expect(body).toMatch(/overflow(-[xy])?:\s*auto/);
    expect(body).toMatch(/position:\s*relative/);
  });
});
