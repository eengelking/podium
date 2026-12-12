// The controls beside the members stack in a thread header share its vertical center (#1350).
// jsdom does not lay out flex rows, so this reads chat.css: the shared header row centers its items,
// so a shorter control such as Leave conversation is not pinned to the top edge of the taller members stack.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(process.cwd(), "src/fleet/chat.css"), "utf8");

describe("thread header row (#1350)", () => {
  const rule = /\.ch-head-top\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";

  it("centers its controls vertically", () => {
    expect(rule).toMatch(/align-items:\s*center/);
  });
});
