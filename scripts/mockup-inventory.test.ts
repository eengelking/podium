import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { lintMockup, matchesAll, readRows, tagWords, worktreeDirs } from "./mockup-inventory.mjs";

const good = `<!doctype html><title>Podium: chat ended</title><link rel="stylesheet" href="../frontend/src/fleet/tokens.css">
<style>/* #1234 chat, with #fff in a comment */ .al-shell { --al-bg: #fff; } body { color: var(--ink); }</style>
<button aria-label="Copy">Copy</button> light narrow`;

describe("mockup-inventory find", () => {
  it("matches the start of a word, never the middle, and needs every word", () => {
    const tags = tagWords("podium-admin-memories.html", "<title>Podium: Admin memories</title>");
    expect(matchesAll(tags, ["memor"])).toBe(true);
    expect(matchesAll(tags, ["dm"])).toBe(false);
    expect(matchesAll(tags, ["admin", "memor"])).toBe(true);
    expect(matchesAll(tags, ["admin", "chat"])).toBe(false);
    expect(matchesAll(tags, ["a"])).toBe(false);
  });

  it("reads rows with boards first", () => {
    const dir = mkdtempSync(join(tmpdir(), "mockup-inv-"));
    writeFileSync(join(dir, "podium-card.html"), "<title>Podium: card</title>");
    writeFileSync(join(dir, "podium-align-chat.html"), "<title>Podium: chat board</title><!-- #1404 -->");
    const rows = readRows(dir);
    expect(rows.map((r) => r.kind)).toEqual(["board", "mockup"]);
    expect(rows[0].issues).toEqual(["1404"]);
  });

  it("marks a page found in another worktree, and finds no worktrees outside a repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "mockup-inv-"));
    writeFileSync(join(dir, "podium-chat.html"), "<title>Podium: chat</title>");
    const [row] = readRows(dir, "issue-1");
    expect(row.file).toBe("[issue-1] mockup/podium-chat.html");
    expect(row.changed).toBe("in a worktree");
    expect(worktreeDirs(dir)).toEqual([]);
  });
});

describe("mockup-inventory lint", () => {
  it("passes a clean page, ignoring comments and the one shell palette block", () => {
    expect(lintMockup(good, "mockup/podium-align-chat.html")).toEqual([]);
  });

  it("reports a :root, a literal, an attribute literal, a scroller, a missing link, a home path and a session link", () => {
    const bad = `<title>x</title><style>:root { --a: 1; } .a { color: #f00; overflow: auto; }</style><svg><rect fill="#00f"/></svg>/Users/sam/x ${["https://claude.ai", "code", "x"].join("/")} REPLACE`;
    const out = lintMockup(bad, "mockup/podium-align-x.html").join("\n");
    for (const part of [":root", "color literal", "overflow", "tokens.css", "home-folder", "session link", "REPLACE", "Copy button", "aria-", "narrow"]) expect(out).toContain(part);
    expect(out).toContain("#f00");
    expect(out).toContain("#00f");
  });

  it("does not read an id selector as a color", () => {
    expect(lintMockup(good + "<style>#cafe { margin: 0; } a #bad, #fee { padding: 0; }</style>", "mockup/podium-card.html")).toEqual([]);
    expect(lintMockup(good + "<style>#cafe { color: #abc; }</style>", "mockup/podium-card.html").join()).toContain("#abc");
  });

  it("exempts only the first shell palette block, not a second one", () => {
    const two = `${good}<style>.al-shell { --al-bg: #f00; }</style>`;
    expect(lintMockup(two, "mockup/podium-align-chat.html").join()).toContain("#f00");
  });

  it("limits frames and states", () => {
    const crowded = "<section>" + '<div class="al-frame"></div>'.repeat(9) + "</section>";
    expect(lintMockup(good + crowded, "mockup/podium-card.html").join()).toContain("9 app frames in one section");
    const spread = ("<section>" + '<div class="al-frame"></div>'.repeat(8) + "</section>").repeat(5);
    expect(lintMockup(good + spread, "mockup/podium-card.html").join()).not.toContain("app frames");
    const states = '<div class="al-states"><div class="al-state"></div>'.repeat(1) + '<div class="al-state"></div>'.repeat(5);
    expect(lintMockup(good + states, "mockup/podium-card.html").join()).toContain("6 states");
  });
});
