// A long model name stays inside the Model column of the Agents table (#975).
// jsdom does no layout, so the CSS half reads fleet.css: every row layout gives the Model track 148px, and the chip in
// that cell is as wide as the cell with its label clipped by an ellipsis instead of painting over Effort and Context.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ModelChip } from "./components/Chips";

afterEach(cleanup);

const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8");

/** The declarations of the first rule whose selector is exactly `selector`, or "" when there is none. */
function rule(selector: string): string {
  const esc = selector.replaceAll(/[.[\]()>:*+~ ]/g, (c) => `\\${c}`);
  return new RegExp(String.raw`(?:^|\n)\s*${esc}\s*\{([^}]*)\}`).exec(css)?.[1] ?? "";
}

describe("the model chip with a long name (#975)", () => {
  const long = "google/gemma-4-26b-a4b-it";

  it("keeps the label in its own element, so it can be clipped, and the full id as the title", () => {
    render(<ModelChip family="other" model={long} label={long} />);
    const label = screen.getByText(long);
    expect(label.tagName).toBe("SPAN");
    const chip = label.closest(".chip")!;
    expect(chip).toHaveClass("model");
    expect(chip).toHaveAttribute("title", long);
  });

  it("clips the label with an ellipsis and lets the chip shrink to its cell", () => {
    const label = rule(".podium .chip.model > span");
    expect(label).toMatch(/min-width:\s*0/);
    expect(label).toMatch(/overflow:\s*hidden/);
    expect(label).toMatch(/text-overflow:\s*ellipsis/);
    const inRow = rule(".podium .trow .cell .chip.model");
    expect(inRow).toMatch(/width:\s*100%/);
    expect(inRow).toMatch(/min-width:\s*0/);
    expect(inRow).toMatch(/box-sizing:\s*border-box/);
  });

  it("gives the Model track 148px in every row layout, wide and narrow", () => {
    const tracks = [...css.matchAll(/\.podium \.trow(?:\.no-eff)?(?:\.no-ctx)? \{ (?:display: grid; )?grid-template-columns: ([^;]*);/g)].map((m) => m[1]);
    expect(tracks).toHaveLength(8);
    for (const t of tracks) {
      expect(t.split("1fr) ")[1]).toMatch(/^148px /);
    }
  });

  // 56px for the Model track and 16px for the Status track, which shows "waiting on monitor" in full (#1267).
  it("raises the table's minimum width by the same 56px", () => {
    expect(rule(".podium .trow")).toMatch(/min-width:\s*calc\(964px /);
    expect(rule(".podium .trow.no-eff")).toMatch(/min-width:\s*calc\(902px /);
    expect(rule(".podium .trow.no-ctx")).toMatch(/min-width:\s*calc\(812px /);
    expect(rule(".podium .trow.no-eff.no-ctx")).toMatch(/min-width:\s*calc\(750px /);
  });
});

// A long model name on a wall card keeps the session's name visible and stays inside the card (#1028).
describe("the model chip on a wall card with a long name (#1028)", () => {
  it("lets the model group shrink and caps its width, so it cannot push the session name out", () => {
    const mdl = rule(".podium .card.sc .mdl");
    expect(mdl).not.toMatch(/flex:\s*none/);
    expect(mdl).toMatch(/min-width:\s*0/);
    expect(mdl).toMatch(/max-width:\s*\d+%/);
  });

  it("clips the chip's label in the card header with an ellipsis, as the Agents table does", () => {
    const chip = rule(".podium .card.sc .mdl .chip.model");
    expect(chip).toMatch(/min-width:\s*0/);
    expect(chip).toMatch(/overflow:\s*hidden/);
    expect(rule(".podium .card.sc .mdl .chip.model > i")).toMatch(/flex:\s*none/);
  });

  it("keeps the harness badge and effort meter at full size", () => {
    expect(rule(".podium .card.sc .mdl > :not(.chip.model)")).toMatch(/flex:\s*none/);
  });
});
