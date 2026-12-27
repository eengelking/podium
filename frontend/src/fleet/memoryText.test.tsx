// The text of a memory as the board draws it (#1675): its blocks, its [[links]] and the marks of a search, and the version diff's folds. Pure helpers, no page.
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { Marked, Md, plainOf, targetsOf, titleKey, toIds, toNames } from "./MemoryText";
import { changesOf, foldRows, labelOf, versionLines } from "./MemoryVersions";
import { logWho, logWords, Named, textOf } from "./logWords";
import { foldLog } from "./MemorySections";
import type { MemoryLogEntry } from "./respondApi";
import { wordsOf } from "./recordLines";

const A = "11111111-1111-1111-1111-111111111111";
const targets = targetsOf([{ id: A, name: "feedback_api-errors" }]);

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
    // #1157: a review's edit, which only its owner approves, in the board's words.
    expect(labelOf(v({ authorKind: "review" }), 1, 3)).toBe("Edited by the review, approved by you");
  });
});

describe("the log", () => {
  const e = (id: number, act: string, t: number, personId = 4) => ({ id, act, t, memoryId: null, personId, agentName: null, memoryName: "m" });
  const said = (entry: Partial<MemoryLogEntry> & { act: string }, count = 1) => textOf(logWords({ ...e(1, entry.act, 0), ...entry }, "this memory", count, "today"));
  it("folds Opened lines of one person on one day", () => {
    const folded = foldLog([e(4, "open", 1000), e(3, "open", 900), e(2, "change", 800), e(1, "open", 700, 5)], (x) => String(x.personId));
    expect(folded.map((f) => f.count)).toEqual([2, 1, 1]);
  });
  it("names the memory on every line, in one wording (#1680)", () => {
    expect(said({ act: "open" })).toBe("Opened m");
    expect(said({ act: "open" }, 2)).toBe("Opened m 2 times today");
    expect(said({ act: "change" })).toBe("Changed m");
    expect(said({ act: "flag" })).toBe("Flagged m");
    expect(said({ act: "delete" })).toBe("Moved m to Recently deleted");
    expect(said({ act: "unflag" })).toBe("Cleared the flag on m");
    expect(said({ act: "unflag", clearReason: "Fixed in build.yml." })).toBe("Cleared the flag on m. Reason: Fixed in build.yml.");
    expect(said({ act: "pin" })).toBe("Pinned in chat: m");
    expect(said({ act: "out-of-date" })).toBe("Noticed a request out of date for m");
    expect(said({ act: "open", memoryName: null })).toBe("Opened this memory");
    expect(said({ act: "zzz" })).toBe("zzz m");
  });
  it("says what a line about no memory did", () => {
    expect(said({ act: "session-load", loadedCount: 3 })).toBe("Loaded a session with 3 memories");
    expect(said({ act: "session-load", loadedCount: null })).toBe("Loaded a session with memories");
    expect(said({ act: "search" })).toBe("Searched");
    expect(said({ act: "offer-block" })).toBe("Blocked a sender of offers");
  });
  it("says who did it, with the agent and its machine", () => {
    const who = (o: Partial<MemoryLogEntry>) => logWho({ ...e(1, "open", 0), ...o }, 4);
    expect(who({})).toBe("You, in the console");
    expect(who({ agentName: "main", machine: "dev-laptop" })).toBe("Your agent main, on dev-laptop");
    expect(who({ agentId: "a1", machine: null })).toBe("Your agent");
    expect(who({ personId: 5, personName: "Sam Okafor" })).toBe("Sam Okafor");
    expect(who({ personId: 5, personName: "Mara Quist", agentName: "w", machine: "build-pi" })).toBe("Mara Quist's agent, on build-pi");
    expect(who({ personId: null, agentName: "worker" })).toBe("worker, an agent");
    expect(who({ personId: null, agentId: "a1" })).toBe("An agent");
    expect(who({ personId: 9 })).toBe("A person");
  });
  it("links the name of a memory that can be opened, and no other", () => {
    const words = logWords({ ...e(1, "delete", 0) });
    const { container, rerender } = render(<Named words={words} id="11111111-1111-1111-1111-111111111111" open />);
    expect(container.querySelector("a")).toHaveTextContent("m");
    expect(container).toHaveTextContent("Moved m to Recently deleted");
    rerender(<Named words={words} id="11111111-1111-1111-1111-111111111111" open={false} />);
    expect(container.querySelector("a")).toBeNull();
    expect(container).toHaveTextContent("Moved m to Recently deleted");
  });
  it("says what a cleared flag was in a project's record, without the reason", () => {
    const w = wordsOf({ source: "memory", act: "unflag", memoryId: "m1", memoryName: "deploys", personName: "Sam", agentName: null } as never, "podium");
    expect(w.what).toBe("Cleared the flag on deploys");
  });
});

describe("a memory's Markdown (#1840)", () => {
  const draw = (text: string, words: string[] = []) => render(<Md text={text} targets={targets} words={words} />).container;
  const table = "| Shortcut | Expands to |\n|---|:--|\n| `wni` | **Next** issue |\n| [[api-errors]] | a \\| b | extra |\nafter";

  it("draws a table, with each cell's column name and its inline marks", () => {
    const c = draw(table, ["issue"]);
    expect([...c.querySelectorAll("table.md-table th")].map((h) => h.textContent)).toEqual(["Shortcut", "Expands to"]);
    const cells = [...c.querySelectorAll("tbody td")];
    expect(cells.map((d) => d.getAttribute("data-l"))).toEqual(["Shortcut", "Expands to", "Shortcut", "Expands to"]);
    expect(cells[0]!.querySelector("code")).toHaveTextContent("wni");
    expect(cells[1]!.querySelector("strong")).toHaveTextContent("Next");
    expect(cells[1]!.querySelector("mark")).toHaveTextContent("issue");
    expect(cells[2]!.querySelector("button.mm-link")).toHaveTextContent("feedback_api-errors");
    // A cell past the last column is never dropped: what an agent is told is all on the page.
    expect(cells[3]).toHaveTextContent("a | b | extra");
    expect(c.querySelector("table + p")).toHaveTextContent("after");
  });

  it("draws headings by level, a quote, a code block, italic and a link", () => {
    const c = draw("# One\n## Two\n### Three\n> said\n```\nx = [[api-errors]]\n```\n*so* [docs](https://192.0.2.1/a)");
    expect([...c.querySelectorAll("h3, h4, h5")].map((h) => h.tagName)).toEqual(["H3", "H4", "H5"]);
    expect(c.querySelector("blockquote")).toHaveTextContent("said");
    expect(c.querySelector("pre code")).toHaveTextContent("x = [[api-errors]]");
    expect(c.querySelector("pre button")).toBeNull();
    expect(c.querySelector("em")).toHaveTextContent("so");
    expect(c.querySelector("a")).toHaveAttribute("href", "https://192.0.2.1/a");
  });

  it("keeps a single line break, one level of nesting, globs as text, and images and HTML as text", () => {
    const c = draw("Why: one\nHow: two\n\n- a\n  - b\n\nsrc/*.ts and docs/*.md, **x/*.y**\n![chart](https://192.0.2.1/c.png) <script>x</script>");
    expect(c.querySelector("p")!.querySelectorAll("br")).toHaveLength(1);
    expect(c.querySelector("li.md-sub")).toHaveTextContent("b");
    expect(c.querySelector("em")).toBeNull();
    expect(c.querySelector("strong")).toHaveTextContent("x/*.y");
    expect(c.querySelector("img, script, a")).toBeNull();
    expect(c.textContent).toContain("![chart](https://192.0.2.1/c.png) <script>x</script>");
  });
});

describe("a memory's Markdown at its edges (#1840)", () => {
  const draw = (text: string) => render(<Md text={text} targets={targets} />).container;

  it("leaves ** globs as written", () => {
    const text = "src/**/*.ts and test/**/*.ts\n**/dist and **/node_modules";
    const c = draw(text);
    expect(c.querySelector("strong, em")).toBeNull();
    expect(c.textContent).toBe(text.replace("\n", ""));
  });

  it("ends a table at a list, a heading or a quote that follows it with no blank line", () => {
    const c = draw("| a | b |\n|---|---|\n| 1 | 2 |\n- run `x | y`\n\n| a |\n|---|\n# x | y\n\n| a |\n|---|\n> x | y");
    expect(c.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(c.querySelector("li")).toHaveTextContent("run x | y");
    expect(c.querySelector("h3")).toHaveTextContent("x | y");
    expect(c.querySelector("blockquote")).toHaveTextContent("x | y");
  });

  it("names a card's cell without a header link's address", () => {
    expect(draw("| [Docs](https://192.0.2.1/a) |\n|---|\n| x |").querySelector("td")).toHaveAttribute("data-l", "Docs");
  });
});
