// A destructive button keeps its red text inside a small modal, an ask box and the compose box (#1452).
// jsdom does not resolve the cascade, so this reads fleet.css: every rule that sets color on the non-primary buttons
// of .modal.sm, .ask or .compose must skip .bad and .dng, or its higher specificity beats .podium .btn.bad again.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const overrides = rules.filter((r) => /(^|[\s;])color:/.test(r.body) && /\.(ask|compose|modal\.sm) \.btn:not\(\.pri\)/.test(r.sel));

describe("destructive buttons keep the critical text color (#1452)", () => {
  it("finds the non-primary button color rule", () => {
    expect(overrides.length).toBeGreaterThan(0);
  });

  it("skips .bad and .dng in every selector of that rule", () => {
    const missing = overrides
      .flatMap((r) => r.sel.split(",").map((s) => s.trim()))
      .filter((s) => !s.includes(":not(.bad)") || !s.includes(":not(.dng)"));
    expect(missing).toEqual([]);
  });

  it("gives .dng the critical text color outside Admin too", () => {
    expect(rules.some((r) => r.sel === ".podium .btn.dng" && /color:\s*var\(--crit-text\)/.test(r.body))).toBe(true);
  });

  it("gives .dng only the critical text color, so Admin's .dng keeps its base border and fill", () => {
    const dng = rules.find((r) => r.sel === ".podium .btn.dng");
    expect(dng?.body).toMatch(/color:\s*var\(--crit-text\)/);
    expect(dng?.body).not.toMatch(/border|background/);
  });
});
