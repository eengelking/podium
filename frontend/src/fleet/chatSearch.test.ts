// Chat's search in the console (#1036): the filters as they are sent, the routes a search asks, and the merge and paging of what each audience's route answers.
import { describe, expect, it } from "vitest";
import {
  CALL_MAX,
  NO_FILTERS,
  applied,
  asksForAnything,
  bodyOf,
  compareHits,
  complete,
  dayMs,
  excerptOf,
  freshRead,
  kindOf,
  linkOf,
  mergedPage,
  nextCall,
  pickedOf,
  reasonOf,
  refsOf,
  sourcesOf,
  withPage,
  wordsOf,
  type SearchItem,
  type SearchPage,
  type SourceRead,
} from "./chatSearch";

const hit = (id: string, at: number, pinned = false, thread = "public"): SearchItem => ({ id, audience: "public", thread, at, pinned, authorKind: "person", author: "person:1", authorName: "Ed", text: `text ${id}`, editedAt: null });
const pageOf = (items: SearchItem[], total: number, offset = 0, limit = 50): SearchPage => ({ ok: true, audience: "public", items, total, offset, limit });

describe("the filters as they are sent", () => {
  it("reads an issue or a milestone the way the server does, and says when it is neither", () => {
    expect(linkOf("")).toBeNull();
    expect(linkOf(" #1521 ")).toEqual({ issue: "#1521" });
    expect(linkOf("1521")).toEqual({ issue: "#1521" });
    expect(linkOf("v1.8")).toEqual({ milestone: "v1.8" });
    expect(linkOf("1.8.2")).toEqual({ milestone: "v1.8.2" });
    expect(linkOf("V2.0")).toEqual({ milestone: "v2.0" });
    expect(linkOf("v1")).toEqual({ bad: true });
    expect(linkOf("#12345678")).toEqual({ bad: true });
    expect(linkOf("retry")).toEqual({ bad: true });
  });

  it("takes From as the start of its day and To as the end of its day, and refuses From after To", () => {
    expect(dayMs("2026-11-10", false)).toBe(new Date(2026, 10, 10).getTime());
    expect(dayMs("2026-11-10", true)).toBe(new Date(2026, 10, 10, 23, 59, 59, 999).getTime());
    expect(dayMs("", false)).toBeNull();
    expect(dayMs("10/11/2026", false)).toBeNull();
    const a = applied({ ...NO_FILTERS, from: "2026-11-10", to: "2026-11-10", link: "v1.8", author: { kind: "person", id: 4, name: "Maya" } });
    expect(a).toMatchObject({ from: new Date(2026, 10, 10).getTime(), to: new Date(2026, 10, 10, 23, 59, 59, 999).getTime(), milestone: "v1.8", author: { kind: "person", id: 4 }, errors: {} });
    // The name is the person's to read, never sent: the author goes by id.
    expect(JSON.stringify(a)).not.toContain("Maya");
    const bad = applied({ ...NO_FILTERS, from: "2026-11-12", to: "2026-11-10", link: "soon" });
    expect(bad.from).toBeUndefined();
    expect(bad.to).toBeUndefined();
    expect(bad.issue).toBeUndefined();
    expect(bad.errors.dates).toMatch(/From is after To/);
    expect(bad.errors.link).toMatch(/#1521/);
  });

  it("asks for nothing with no words and no filter, and for something with either", () => {
    expect(asksForAnything("  ", NO_FILTERS, applied(NO_FILTERS))).toBe(false);
    expect(asksForAnything("retry", NO_FILTERS, applied(NO_FILTERS))).toBe(true);
    const f = { ...NO_FILTERS, link: "#1521" };
    expect(asksForAnything("", f, applied(f))).toBe(true);
    // A filter that is not sent (it is wrong) is not a search.
    const g = { ...NO_FILTERS, link: "soon" };
    expect(asksForAnything("", g, applied(g))).toBe(false);
  });
});

describe("the routes a search asks", () => {
  it("asks every audience's route when no conversation is chosen", () => {
    expect(sourcesOf(NO_FILTERS).map((s) => s.route)).toEqual(["public", "my-group", "dm", "conversations", "group-channels"]);
  });

  it("asks only the chosen conversations' routes, each narrowed to its thread, and an Admin's picked channel on its own", () => {
    const f = {
      ...NO_FILTERS,
      conversations: [
        { thread: "dm:a|b", name: "Tester", audience: "direct" as const },
        { thread: "gch:7", name: "data-ml", audience: "gchannel" as const, other: { groupId: 7, members: 2 } },
        { thread: "public:release-notes", name: "release-notes", audience: "public" as const },
      ],
    };
    expect(sourcesOf(f)).toEqual([
      { key: "in:dm:a|b", route: "dm", conversation: "dm:a|b" },
      { key: "picked:7", route: "group-channels", conversation: "gch:7", picked: [7] },
      { key: "in:public:release-notes", route: "public", conversation: "public:release-notes" },
    ]);
    expect(pickedOf(f)).toEqual([7]);
  });

  it("sends the query in the body with the filters by id, and confirm only with a picked channel", () => {
    const a = applied({ ...NO_FILTERS, link: "#1521", author: { kind: "agent", sessionId: "s-1", name: "Tester" } });
    expect(bodyOf("retry loop", a, { key: "public", route: "public" }, 50, 50)).toEqual({ query: "retry loop", author: { kind: "agent", sessionId: "s-1" }, issue: "#1521", offset: 50, limit: 50 });
    expect(bodyOf("x", a, { key: "picked:7", route: "group-channels", conversation: "gch:7", picked: [7] }, 0, 10)).toMatchObject({ conversation: "gch:7", picked: [7], confirm: true });
    expect(bodyOf("y".repeat(1500), applied(NO_FILTERS), { key: "public", route: "public" }, 0, 1).query).toHaveLength(1000);
  });
});

describe("merging what the routes answer", () => {
  it("orders pinned first, then the newest, then the id by code unit", () => {
    const list = [hit("b", 5), hit("a", 5), hit("z", 1, true), hit("c", 9), hit("Y", 5)];
    expect(list.sort(compareHits).map((i) => i.id)).toEqual(["z", "c", "Y", "a", "b"]);
  });

  it("asks each route for the window's rows in steps of at most 100, and stops when it has them", () => {
    let r: SourceRead = freshRead();
    expect(nextCall(r, 50)).toEqual({ offset: 0, limit: 50 });
    r = withPage(r, { offset: 0, limit: 50 }, pageOf([hit("a", 1)], 1));
    // One row in all: the route has nothing more for any window.
    expect(complete(r, 50)).toBe(true);
    expect(nextCall(r, 250)).toBeNull();
    let big: SourceRead = freshRead();
    expect(nextCall(big, 250)).toEqual({ offset: 0, limit: 250 > CALL_MAX ? CALL_MAX : 250 });
    big = withPage(big, { offset: 0, limit: 100 }, pageOf(Array.from({ length: 100 }, (_, i) => hit(`m${i}`, 1000 - i)), 400));
    expect(nextCall(big, 250)).toEqual({ offset: 100, limit: 100 });
    big = withPage(big, { offset: 100, limit: 100 }, pageOf(Array.from({ length: 100 }, (_, i) => hit(`n${i}`, 800 - i)), 400));
    expect(nextCall(big, 250)).toEqual({ offset: 200, limit: 50 });
  });

  it("moves past rows the server refused, so a short page does not shift the next one", () => {
    let r = withPage(freshRead(), { offset: 0, limit: 3 }, pageOf([hit("a", 3), hit("c", 1)], 4));
    expect(r.next).toBe(3);
    expect(nextCall(r, 4)).toEqual({ offset: 3, limit: 1 });
    // An empty page while the total says more ends the source, so the read cannot ask forever.
    r = withPage(r, { offset: 3, limit: 1 }, pageOf([], 4));
    expect(nextCall(r, 10)).toBeNull();
  });

  it("gives the same rows for a page as a merge of every row, whichever route holds them", () => {
    // Three routes' full lists, in their own order, and the merge of all of them as the reference.
    const lists = [0, 1, 2].map((k) => Array.from({ length: 37 + k * 11 }, (_, i) => hit(`r${k}-${String(i).padStart(3, "0")}`, 10_000 - ((i * 7 + k * 3) % 300), (i + k) % 9 === 0)).sort(compareHits));
    const every = lists.flat().sort(compareHits);
    for (const size of [5, 25, 50]) {
      for (let at = 0; at * size < every.length; at++) {
        const end = (at + 1) * size;
        const reads = lists.map((list) => {
          let r = freshRead();
          for (let c = nextCall(r, end); c; c = nextCall(r, end)) r = withPage(r, c, pageOf(list.slice(c.offset, c.offset + c.limit), list.length, c.offset, c.limit));
          return r;
        });
        const got = mergedPage(reads, at * size, size);
        expect(got.total).toBe(every.length);
        expect(got.items.map((i) => i.id)).toEqual(every.slice(at * size, end).map((i) => i.id));
      }
    }
  });

  it("leaves a route that failed out of the page and the total", () => {
    const ok = withPage(freshRead(), { offset: 0, limit: 50 }, pageOf([hit("a", 2)], 1));
    const failed: SourceRead = { ...freshRead(), error: new Error("down") };
    expect(mergedPage([ok, failed], 0, 50)).toEqual({ items: [ok.items[0]], total: 1 });
    expect(nextCall(failed, 50)).toBeNull();
  });
});

describe("what a result shows", () => {
  it("finds the issues and milestones a message names, as the server reads them", () => {
    expect(refsOf("Fixed in #1534 for v1.7 and v1.7, see https://x/issues/1521; not a#12 or v1.7.1.2 or 1.8")).toEqual(["#1534", "#1521", "v1.7"]);
  });

  it("marks the words searched for, and cuts a long text to the part around them", () => {
    expect(wordsOf("Retry  LOOP, retry")).toEqual(["retry", "loop"]);
    const short = excerptOf("The retry loop never backs off.", ["retry", "loop"]);
    expect(short.cut).toBe(false);
    expect(short.pieces.filter((x) => x.hit).map((x) => x.text)).toEqual(["retry", "loop"]);
    expect(short.pieces.map((x) => x.text).join("")).toBe("The retry loop never backs off.");
    // A word inside another word is not marked.
    expect(excerptOf("preretry", ["retry"]).pieces.some((x) => x.hit)).toBe(false);
    const long = `${"a ".repeat(400)}the retry loop${" b".repeat(400)}`;
    const cut = excerptOf(long, ["retry"]);
    expect(cut.cut).toBe(true);
    const text = cut.pieces.map((x) => x.text).join("");
    expect(text.startsWith("… ")).toBe(true);
    expect(text.endsWith(" …")).toBe(true);
    expect(text).toContain("retry");
    expect(text.length).toBeLessThan(340);
  });

  it("marks the words where they are in the text, when lower case is longer than the text (İ)", () => {
    // "İ" is one character, and "i̇" (two) in lower case: the marks must not move by one after it.
    const hits = (t: string, w: string[]) => excerptOf(t, w).pieces.map((x) => (x.hit ? `[${x.text}]` : x.text)).join("");
    expect(hits("İstanbul incident", ["incident"])).toBe("İstanbul [incident]");
    expect(hits("İstanbul incident", ["İstanbul".toLowerCase()])).toBe("[İstanbul] incident");
    expect(hits("İİ retry İ", ["retry"])).toBe("İİ [retry] İ");
    // The cut of a long text is around the word too, however many such characters come before it.
    const long = `${"İ".repeat(300)} incident${" x".repeat(300)}`;
    const cut = excerptOf(long, ["incident"]);
    expect(cut.pieces.filter((x) => x.hit).map((x) => x.text)).toEqual(["incident"]);
    // Greek's final sigma is the one letter whose lower case depends on where it is: a word ending in it is still found.
    expect(hits("ΟΔΟΣ ένα", wordsOf("ΟΔΟΣ"))).toBe("[ΟΔΟΣ] ένα");
  });

  it("names the kind of each conversation, and reads a refusal's code", () => {
    expect(["public", "public:x", "gch:3", "group:1", "convo:c1", "dm:a|b", "?"].map(kindOf)).toEqual(["Public channel", "Public channel", "Group channel", "My group", "Conversation", "Direct message", "Conversation"]);
    expect(reasonOf({ body: { reason: "confirm" } })).toBe("confirm");
    expect(reasonOf(new Error("x"))).toBeNull();
    expect(reasonOf(null)).toBeNull();
  });
});
