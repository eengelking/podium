import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A board is built by copying .claude/skills/podium-mockup/assets/board-template.html. The parts between the TEMPLATE-*-START and -END markers are the
// template's own (the shell styles, the diagram helpers and the board logic), and must stay identical in every board that carries them, so a fix to the
// template is not lost in a copy and two boards never drift. A board's own content (sections, data, diagrams, extra styles) lies outside the markers.
const ROOT = join(__dirname, "..");
const TEMPLATE = readFileSync(join(ROOT, ".claude/skills/podium-mockup/assets/board-template.html"), "utf8");
const BLOCKS = ["CSS", "JS1", "JS2"];

export function block(src: string, name: string): string | null {
  const m = src.match(new RegExp(`/\\*TEMPLATE-${name}-START[^]*?\\*/([^]*?)/\\*TEMPLATE-${name}-END\\*/`));
  return m ? m[1] : null;
}

describe("board template", () => {
  it("has every marked block, once", () => {
    for (const b of BLOCKS) {
      expect(block(TEMPLATE, b), `missing ${b}`).not.toBeNull();
      expect(TEMPLATE.split(`TEMPLATE-${b}-START`).length - 1).toBe(1);
    }
  });

  it("is carried unchanged by every board built from it", () => {
    const dir = join(ROOT, "mockup");
    const boards = readdirSync(dir).filter((f) => f.startsWith("podium-align-") && f.endsWith(".html")).map((f) => [f, readFileSync(join(dir, f), "utf8")] as const);
    const fromTemplate = boards.filter(([, s]) => s.includes("TEMPLATE-CSS-START"));
    const drift = fromTemplate.flatMap(([f, s]) => BLOCKS.filter((b) => block(s, b) !== block(TEMPLATE, b)).map((b) => `${f}: ${b} differs from the template`));
    expect(drift).toEqual([]);
  });

  it("the block reader returns null when a marker is missing", () => {
    expect(block("no markers here", "CSS")).toBeNull();
    expect(block("/*TEMPLATE-CSS-START: x*/ a /*TEMPLATE-CSS-END*/", "CSS")).toBe(" a ");
  });
});
