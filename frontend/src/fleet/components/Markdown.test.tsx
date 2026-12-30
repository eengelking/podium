import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./Markdown";

afterEach(cleanup);

const html = (src: string) => render(<Markdown source={src} />).container.innerHTML;
const dom = (src: string) => render(<Markdown source={src} />).container;

describe("Markdown", () => {
  it("renders headings", () => {
    const c = dom("# One\n\n## Two\n\n### Three");
    expect([...c.querySelectorAll("h1,h2,h3")].map((h) => [h.tagName, h.textContent])).toEqual([["H1", "One"], ["H2", "Two"], ["H3", "Three"]]);
  });

  it("renders unordered and ordered lists", () => {
    const c = dom("- a\n- b\n\n1. x\n2. y");
    expect([...c.querySelectorAll("ul > li")].map((l) => l.textContent)).toEqual(["a", "b"]);
    expect([...c.querySelectorAll("ol > li")].map((l) => l.textContent)).toEqual(["x", "y"]);
  });

  it("renders bold, italic and inline code", () => {
    const c = dom("a **bold** and *it* and _it2_ and `code` here");
    expect(c.querySelector("strong")!.textContent).toBe("bold");
    expect([...c.querySelectorAll("em")].map((e) => e.textContent)).toEqual(["it", "it2"]);
    expect(c.querySelector("code")!.textContent).toBe("code");
  });

  it("renders a fenced code block verbatim, markup inside left alone", () => {
    const c = dom("```ts\nconst a = **1**;\n  indented\n```");
    expect(c.querySelector("pre code")!.textContent).toBe("const a = **1**;\n  indented");
    expect(c.querySelector("strong")).toBeNull();
  });

  it("keeps a shorter fence inside a longer one as text (#274)", () => {
    const c = dom("````md\nbefore\n```ts\ncode\n```\nafter\n````\n\ntail");
    expect(c.querySelectorAll("pre")).toHaveLength(1);
    expect(c.querySelector("pre code")!.textContent).toBe("before\n```ts\ncode\n```\nafter");
    expect(c.querySelector("p")!.textContent).toBe("tail");
  });

  it("closes a fence on a longer fence, and not on a fence with an info string (#274)", () => {
    const c = dom("```\na\n```js\nb\n`````\n\ntail");
    expect(c.querySelector("pre code")!.textContent).toBe("a\n```js\nb");
    expect(c.querySelector("p")!.textContent).toBe("tail");
  });

  it("closes a fence the text never closes", () => {
    expect(dom("```\nunfinished").querySelector("pre code")!.textContent).toBe("unfinished");
  });

  it("renders block quotes", () => {
    const c = dom("> one\n> two\n\nafter");
    expect(c.querySelector("blockquote")!.textContent).toBe("one two");
    expect(c.querySelector("p")!.textContent).toBe("after");
  });

  it("links a URL with balanced parentheses in full (#274)", () => {
    const a = dom("see [wiki](https://en.wikipedia.org/wiki/A_(b)) now").querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://en.wikipedia.org/wiki/A_(b)");
    expect(a.textContent).toBe("wiki");
  });

  it("does not take a closing parenthesis after the link into the URL (#274)", () => {
    const c = dom("(see [x](https://example.com/p)) end");
    expect(c.querySelector("a")!.getAttribute("href")).toBe("https://example.com/p");
    expect(c.textContent).toBe("(see x) end");
  });

  it("opens links in a new tab without opener or referrer", () => {
    const a = dom("see [the docs](https://example.com/x?a=1)").querySelector("a")!;
    expect(a.getAttribute("href")).toBe("https://example.com/x?a=1");
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    expect(a.textContent).toBe("the docs");
  });

  it("does not make a link of javascript:, data: or other schemes", () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "vbscript:x", "JaVaScRiPt:alert(1)"]) {
      const c = dom(`[click](${bad})`);
      expect(c.querySelector("a")).toBeNull();
      expect(c.textContent).toContain("click");
    }
  });

  it("shows raw HTML as text, never as elements", () => {
    const c = dom('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n**<b>x</b>**');
    expect(c.querySelector("script")).toBeNull();
    expect(c.querySelector("img")).toBeNull();
    expect(c.querySelector("b")).toBeNull();
    expect(c.textContent).toContain("<script>alert(1)</script>");
    expect(c.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("shows HTML inside code and link text as text too", () => {
    const c = dom("`<img onerror=x>` and [<i>t</i>](https://e.com)");
    expect(c.querySelector("img")).toBeNull();
    expect(c.querySelector("i")).toBeNull();
    expect(c.textContent).toContain("<img onerror=x>");
  });

  it("keeps plain text, empty input and odd markup from throwing", () => {
    expect(html("")).toBe("");
    expect(dom("just text").querySelector("p")!.textContent).toBe("just text");
    expect(() => dom("**unclosed *x `y [z](")).not.toThrow();
    expect(() => dom("#\n-\n1.\n>")).not.toThrow();
  });

  // Golden output captured from the regex implementation before it was rewritten without backtracking
  // (#362); the rewrite must render every one of these exactly as before.
  it("renders a table of ordinary and odd inputs unchanged (#362)", () => {
    const cases = [
      "# H1\n###### H6\n####### seven\n#nospace\n#   spaced   ",
      "#\n##\n# \n#\t tab",
      "1. a\n2) b\n  10. c\n1.x\n1 .x\n 1. nbsp",
      "- a\n* b\n+ c\n  - d\n-x\n- \n-\n-\tt",
      "- a\n1. b\n- c\n\n> q\n- d",
      "`code` and ``two`` and `` and `a\nb` end",
      "**bold** __bold2__ ****  **a** **a* *a** ** a **",
      "*it* *a b* * a* *a *b* _it_ _a b_ _ a_ snake_case_name _a_b_ (_a_) x_a_",
      "***both*** **_mix_** *__mix__* _**mix**_",
      "[a](https://e.com) [a](https://e.com/p_(q)) [a](https://e.com/(a(b))) [a]() [](https://e.com) [a](mailto:x@y.z)",
      "[a](javascript:x) [a](https://e.com space) [a](https://e.com/(x y)) [[a]](https://e.com)",
      "**unclosed *x `y [z](",
      "[a](https://e.com **b** `c` *d*) and [**b** *i*](https://e.com)",
      "a **b `c** d` e *f `g* h`",
      "> quote *it*\n>no space\n>\n> - not a list",
      "para one\nstill one\n\npara two",
      "  - indented\n    1. nested\n\t* tabbed",
      "```\n- not a list\n# not a heading\n```\n# after",
      "é **über** _éa_ é_a_é 日本_語_",
      "* \n*\n** \n- *a*",
      "[a [b](https://e.com) [c](https://e.com/(x)y) [d](https://e.com/(x y)) [e](https://e.com/(x",
      "[a]](https://e.com) [[a](https://e.com) [a](https://e.com)) [a]((https://e.com) [a](()) [a](x) [a](ftp://x)",
      "[a](https://e.com/x]y) [a]([b](https://e.com)) **[a](https://e.com)** `[a](https://e.com)` [`a`](https://e.com)",
      "[a](" + "[b](c) ".repeat(3) + "[x](https://e.com/(a)(b)) end [y](https://e.com",
      "# t x\n- a b\n1. a b\n- a  \n#  ",
    ];
    const out: Record<string, string> = {};
    cases.forEach((c, i) => (out[`${i}: ${JSON.stringify(c)}`] = html(c)));
    expect(out).toMatchSnapshot();
  });

  // Hostile text reaches this renderer from sessions, so a long run of one marker must not stall the tab.
  describe("stays linear on pathological input (#362)", () => {
    // Slowness is judged by how the time grows, not by a clock limit: on 8 times the input a linear renderer takes about
    // 8 times as long and a quadratic one about 64 times, and the limit of 24 sits between them. The fastest of several
    // runs is kept, and that ignores a pause (a garbage collection, a descheduled thread) only if some run escapes it, so
    // the sizes are small: the large input renders in 5 ms or so, 10 under coverage. At the 60,000 units this once timed,
    // a call took 200 ms, no run escaped a busy machine's pauses, and the ratio went over its limit (#1754).
    // React's string renderer runs the whole component and leaves out jsdom's own cost for each node.
    const SMALL = 500;
    const LARGE = SMALL * 8;
    const MAX_RATIO = 24;
    const REPS = 20;
    const CEILING_MS = 1000;
    const time = (src: string): number => {
      const t0 = performance.now();
      renderToStaticMarkup(<Markdown source={src} />);
      const took = performance.now() - t0;
      // A call this slow is a catastrophe, so stop at once instead of timing it again.
      if (took > CEILING_MS) throw new Error(`Markdown took ${Math.round(took)} ms on ${src.length} characters`);
      return took;
    };
    const growth = (build: (n: number) => string): number => {
      const small = build(SMALL);
      const large = build(LARGE);
      let bestSmall = Infinity;
      let bestLarge = Infinity;
      // The sizes take turns, so a busy spell falls on both.
      for (let i = 0; i < REPS; i++) {
        bestSmall = Math.min(bestSmall, time(small));
        bestLarge = Math.min(bestLarge, time(large));
      }
      return bestLarge / Math.max(bestSmall, 0.01);
    };
    const pathological: Record<string, (n: number) => string> = {
      "backticks": (n) => "`a".repeat(n),
      "bold opens": (n) => "**a".repeat(n),
      "underscore bold opens": (n) => "__a".repeat(n),
      "link opens": (n) => "[a](".repeat(n),
      "open brackets": (n) => "[".repeat(n * 2),
      "open brackets with text": (n) => "[a".repeat(n),
      "link text then a long url run": (n) => "[a](" + "[a]".repeat(n),
      "link text then groups": (n) => "[a](" + "[b](c)".repeat(n),
      "link text then closers": (n) => "[a](" + "x]".repeat(n),
      "link url parens": (n) => "[a](" + "(a".repeat(n),
      "link url nested parens": (n) => "[a](" + "(a)".repeat(n) + "(",
      "italic opens": (n) => "*a ".repeat(n),
      "underscore opens": (n) => "_a ".repeat(n),
      "a lone star then text": (n) => "*" + "a".repeat(n * 2),
      "a lone underscore then text": (n) => "_" + "a".repeat(n * 2),
      "a lone bracket then text": (n) => "[" + "a".repeat(n * 2),
      "bracket text then no paren": (n) => "[a]".repeat(n),
      "spaces then no marker": (n) => " ".repeat(n * 2),
      "spaces then dash": (n) => " ".repeat(n * 2) + "-",
      "spaces then digit": (n) => " ".repeat(n * 2) + "1",
      "spaces then digit dot": (n) => " ".repeat(n * 2) + "1.",
      "digits then no dot": (n) => "1".repeat(n * 2),
      "heading hashes": (n) => "#".repeat(n * 2),
      "heading hashes then spaces": (n) => "#" + " ".repeat(n * 2),
      "dash then spaces": (n) => "-" + " ".repeat(n * 2),
      "many dash lines": (n) => "-\n".repeat(n),
    };
    for (const [name, build] of Object.entries(pathological)) {
      it(name, () => {
        expect(growth(build)).toBeLessThan(MAX_RATIO);
      });
    }
  });

  it("handles a large text", () => {
    const big = Array.from({ length: 2000 }, (_, i) => `- item ${i} with **bold**`).join("\n");
    expect(dom(big).querySelectorAll("li")).toHaveLength(2000);
  });
});
