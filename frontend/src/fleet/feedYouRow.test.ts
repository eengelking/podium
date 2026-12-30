// The feed's "You, from Podium:" row wraps like the other rows (#1575). Its class, "you", is also the owner tag chip's, whose
// nowrap and border must not reach it. jsdom has no layout, so this asks which rules of fleet.css match each element.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** Every declaration, from any rule outside an at-rule, whose selector matches the element. */
function declared(el: Element): string {
  const top = css.replace(/@[^{}]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
  return [...top.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => !selector!.includes("::") && el.matches(selector!.trim()))
    .map(([, , body]) => body)
    .join(";");
}
function draw(html: string, pick: string): Element {
  document.body.innerHTML = `<div class="podium">${html}</div>`;
  return document.querySelector(pick)!;
}

describe("the feed's row for what was sent from Podium (#1575)", () => {
  const row = '<li class="you"><span class="k"></span><span class="body"><span class="who">You, from Podium:</span> text</span></li>';
  const places: [string, string][] = [
    ["the card's panel", `<ol class="feed">${row}</ol>`],
    ["the Activity modal", `<div class="modal"><div class="mb feedmb"><ol class="feed hours">${row}</ol></div></div>`],
    ["the replay", `<div class="replay"><ol class="feed">${row}</ol></div>`],
  ];

  it.each(places)("takes none of the owner tag chip's styles in %s", (_, html) => {
    const styles = declared(draw(html, "li.you"));
    expect(styles).not.toMatch(/white-space:\s*nowrap/);
    expect(styles).not.toMatch(/border:\s*1px/);
    expect(styles).not.toMatch(/border-radius/);
    expect(styles).not.toMatch(/font-weight/);
  });

  it("the owner tag is still a chip that does not wrap", () => {
    const styles = declared(draw('<span class="you">you</span>', "span.you"));
    expect(styles).toMatch(/white-space:\s*nowrap/);
    expect(styles).toMatch(/border:\s*1px solid var\(--border\)/);
  });
});
