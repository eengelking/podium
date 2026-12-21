// The text of a memory as the board draws it (#1675): its blocks, its [[links]] and the marks of a search, and the version diff's folds. Pure helpers, no page.
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { blocksOf, Marked, Md, plainOf, targetsOf, titleKey, toIds, toNames } from "./MemoryText";
import { changesOf, foldRows, labelOf, versionLines } from "./MemoryVersions";
import { foldLog, logLine } from "./MemorySections";
import { wordsOf } from "./recordLines";

const A = "11111111-1111-1111-1111-111111111111";
const targets = targetsOf([{ id: A, name: "feedback_api-errors" }]);

describe("blocksOf", () => {
  it("reads a line as a paragraph, # as a heading, and runs of list lines as lists with a second level", () => {
    expect(blocksOf("# Head\nOne\n\n- a\n  - b\n* c\n1. d\n2. e\nEnd")).toEqual([
      { kind: "h", text: "Head" },
      { kind: "p", text: "One" },
      { kind: "list", tag: "ul", items: [{ text: "a", sub: false }, { text: "b", sub: true }, { text: "c", sub: false }] },
      { kind: "list", tag: "ol", items: [{ text: "d", sub: false }, { text: "e", sub: false }] },
      { kind: "p", text: "End" },
    ]);
  });
});

describe("links in the text", () => {
  it("matches a title with or without its type prefix and with - for _, writes ids as titles and titles as ids", () => {
    expect(titleKey("feedback_api_errors")).toBe("api-errors");
    expect(toNames(`See [[id:${A}]] and [[id:99999999-9999-9999-9999-999999999999]].`, targets)).toBe("See [[feedback_api-errors]] and [[id:99999999-9999-9999-9999-999999999999]].");
    expect(toIds("See [[api-errors]], [[nothing]] and [[id:abc]].", targets)).toBe(`See [[id:${A}]], [[nothing]] and [[id:abc]].`);
  });
  it("draws a known link as a button, an unknown id as a deleted memory and an unknown title as its words", () => {
    const { container } = render(<Md text={`[[id:${A}]] [[id:99999999-9999-9999-9999-999999999999]] [[Nothing]] **b** \`c\``} targets={targets} words={["nothing"]} />);
    expect(container.querySelectorAll("button.mm-link")).toHaveLength(1);
    expect(container.textContent).toContain("a memory that was deleted");
    expect(container.querySelector("mark")?.textContent).toBe("Nothing");
  });
  it("marks nothing without words, and says the plain words of a text", () => {
    expect(render(<Marked text="abc" words={[]} />).container.textContent).toBe("abc");
    expect(plainOf(`**x** \`y\` [[id:${A}]] [[id:99999999-9999-9999-9999-999999999999]]`, targets)).toBe("x y feedback_api-errors a memory that was deleted");
  });
});

describe("versions", () => {
  const base = { name: "n", description: "d", body: "a\nb", tags: ["x"] };
  it("lists a changed title, description, type, tags and resources before the text, only where they differ", () => {
    const to = { ...base, name: "m", description: "e", type: "user", tags: ["y"], body: "a\nc", resources: [{ name: "r", description: "rd", content: "rc" }] };
    const from = { ...base, type: "feedback", resources: [] };
    expect(versionLines(to, from)).toEqual(["Title: m", "Description: e", "Type: user", "Tags: y", "a", "c", "Resource r: rd", "rc"]);
    expect(versionLines(base, base)).toEqual(["a", "b"]);
    expect(changesOf(from, to).filter((l) => l.sign !== " ").length).toBeGreaterThan(0);
  });
  it("folds a run of more than four unchanged lines into the first, a count and the last", () => {
    const lines = Array.from({ length: 6 }, (_, i) => ({ sign: " " as const, text: `l${i}` }));
    expect(foldRows(lines)).toEqual([lines[0], { fold: 4 }, lines[5]]);
    expect(foldRows(lines.slice(0, 4))).toHaveLength(4);
  });
  it("names a version by the server's words, its place, or its author", () => {
    const v = (over = {}) => ({ id: "v", t: 1, authorKind: "agent", authorName: "w", current: false, ...over });
    expect(labelOf(v({ label: "Tags added x" }), 1, 3)).toBe("Tags added x");
    expect(labelOf(v(), 2, 3)).toBe("First version");
    expect(labelOf(v({ current: true }), 0, 1)).toBe("Current version");
    expect(labelOf(v(), 0, 1)).toBe("Edited by an agent");
    expect(labelOf(v({ authorKind: "person" }), 1, 3)).toBe("Edited in the console");
  });
});

describe("the log", () => {
  const e = (seq: number, act: string, t: number, personId = 4) => ({ seq, act, t, memoryId: null, personId, agentName: null });
  it("folds Opened lines of one person on one day, and names the memory after every verb but a pin's", () => {
    const folded = foldLog([e(4, "open", 1000), e(3, "open", 900), e(2, "change", 800), e(1, "open", 700, 5)], (x) => String(x.personId));
    expect(folded.map((f) => f.count)).toEqual([2, 1, 1]);
    expect(logLine("change", { change: "Changed" }, new Set(), "m", 1, "today")).toBe("Changed m");
    expect(logLine("open", { open: "Opened" }, new Set(), "m", 2, "today")).toBe("Opened m 2 times today");
    expect(logLine("pin", { pin: "Pinned in chat" }, new Set(["pin"]), "m", 1, "today")).toBe("Pinned in chat");
    expect(logLine("zzz", {}, new Set(), "m", 1, "today")).toBe("zzz m");
  });
  it("says what a cleared flag was in a project's record", () => {
    const w = wordsOf({ source: "memory", act: "unflag", memoryId: "m1", personName: "Sam", agentName: null } as never, "podium");
    expect(w.what).toBe("Cleared the flag on the memory m1");
  });
});

describe("text that is made to be slow (#1675)", () => {
  // A memory is written by another person or their agent, so its Markdown must read in time that grows with its length: no pattern backs up on these.
  const within = (ms: number, run: () => void) => {
    const t0 = performance.now();
    run();
    const took = performance.now() - t0;
    expect(took).toBeLessThan(ms);
  };

  it("reads many unclosed [[ and ** openers, and long runs of spaces after a bullet or a #, in a blink", () => {
    within(500, () => {
      expect(toIds("[[a".repeat(20000), targets)).toBe("[[a".repeat(20000));
      blocksOf(`-${" ".repeat(50000)}x`);
      blocksOf(`#${" ".repeat(50000)}x`);
      render(<Md text={"** a ".repeat(4000) + "[[b ".repeat(4000)} targets={targets} />);
    });
  });

  it("still reads the line with a bullet or # and its spaces, and bold with a lone * inside", () => {
    expect(blocksOf("-     spaced")).toEqual([{ kind: "list", tag: "ul", items: [{ text: "spaced", sub: false }] }]);
    expect(blocksOf("##   Head")).toEqual([{ kind: "h", text: "Head" }]);
    const { container } = render(<Md text="a **b*c** d" targets={targets} />);
    expect(container.querySelector("b")?.textContent).toBe("b*c");
  });
});
