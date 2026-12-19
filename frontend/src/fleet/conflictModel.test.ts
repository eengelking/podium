// The model of a conflict, change by change (#1677): what each choice makes of a change, the record that is saved, the result line by line, and the words a side added.
import { describe, expect, it } from "vitest";
import { autoMerged, changesOf, emptyChoices, hasMarker, recordOf, resultRows, textOf, tagsText, wholeText, wordMarks, type Choices } from "./conflictModel";
import type { SyncConflictParts, SyncRecord } from "./respondApi";

const draft: SyncRecord = { type: "feedback", name: "T", description: "D", body: "x", tags: ["a"], resources: [{ id: "r", name: "n", description: "d", content: "c" }] };
const parts: SyncConflictParts = {
  fields: [{ field: "description", base: "D0", local: "file D", server: "server D" }],
  tags: { local: ["b", "a"], server: ["c"] },
  body: [{ kind: "same", lines: ["top"] }, { kind: "auto", line: 1, side: "server", lines: ["merged"] }, { kind: "conflict", line: 2, base: ["m"], local: ["f1", "f2"], server: ["s1"] }],
};
const changes = changesOf(parts);
const choose = (pick: Choices["pick"], text: Choices["text"] = {}, whole: string | null = null): Choices => ({ pick, text, whole });

describe("the changes of a conflict", () => {
  it("are the fields, the tags and each conflicting stretch, in the order a record reads", () => {
    expect(changes.map((c) => [c.key, c.where, c.canBoth])).toEqual([["description", "description", true], ["tags", "tags", true], ["body-2", "line 3", true]]);
    expect(changes[2]).toMatchObject({ base: "m", file: "f1\nf2", server: "s1", seg: 2 });
    expect(changesOf({ fields: [{ field: "type", base: null, local: "user", server: "project" }], tags: null, body: [{ kind: "conflict", line: 0, base: [], local: ["a"], server: ["b"] }] }).map((c) => [c.key, c.canBoth, c.base])).toEqual([["type", false, null], ["body-0", true, null]]);
  });
  it("counts what the merge settled by itself, and whose side it was", () => {
    expect(autoMerged(parts)).toEqual({ lines: [2], sides: new Set(["server"]) });
  });
});

describe("what a choice makes of a change", () => {
  it("is nothing until chosen, then a side, both with the file's first, or the person's own text (the server's until they write it)", () => {
    const [d, t, b] = changes as [typeof changes[0], typeof changes[0], typeof changes[0]];
    expect(textOf(b, emptyChoices())).toBeNull();
    expect(textOf(b, choose({ "body-2": "file" }))).toBe("f1\nf2");
    expect(textOf(b, choose({ "body-2": "server" }))).toBe("s1");
    expect(textOf(b, choose({ "body-2": "both" }))).toBe("f1\nf2\ns1");
    expect(textOf(d, choose({ description: "both" }))).toBe("file D server D");
    expect(textOf(t, choose({ tags: "both" }))).toBe("b, a, c");
    expect(textOf(b, choose({ "body-2": "edit" }))).toBe("s1");
    expect(textOf(b, choose({ "body-2": "edit" }, { "body-2": "mine" }))).toBe("mine");
    expect(tagsText(["x", "y"])).toBe("x, y");
  });
});

describe("the record that is saved", () => {
  it("takes each chosen change, the server's side for one not chosen, and the draft's resources", () => {
    const r = recordOf(draft, parts, changes, choose({ description: "file", tags: "both" }));
    expect(r).toMatchObject({ description: "file D", tags: ["b", "a", "c"], body: "top\nmerged\ns1", resources: draft.resources, name: "T" });
  });
  it("takes the whole result written by hand for the text, and still follows the chosen fields", () => {
    expect(recordOf(draft, parts, changes, choose({ description: "server" }, {}, "by hand")).body).toBe("by hand");
    expect(recordOf(draft, parts, changes, choose({ description: "server" }, {}, "by hand")).description).toBe("server D");
    expect(wholeText(parts, changes, choose({ "body-2": "file" }))).toBe("top\nmerged\nf1\nf2");
    // As the board's mergedText does: a change not chosen yet starts as an empty line.
    expect(wholeText(parts, changes, emptyChoices())).toBe("top\nmerged\n");
  });
  it("writes a type and a title as chosen", () => {
    const p: SyncConflictParts = { fields: [{ field: "name", base: "T", local: "F", server: "S" }, { field: "type", base: "feedback", local: "user", server: "project" }], tags: null, body: [{ kind: "same", lines: ["x"] }] };
    const cs = changesOf(p);
    expect(recordOf(draft, p, cs, choose({ name: "file", type: "server" }))).toMatchObject({ name: "F", type: "project", body: "x" });
  });
});

describe("the result line by line", () => {
  it("numbers the text, tags each line with its change or Merged by itself, and holds a place for a change not chosen", () => {
    const rows = resultRows(parts, changes, choose({ "body-2": "both" }));
    expect(rows.map((r) => [r.n, r.tag, r.tone, r.text, r.open])).toEqual([
      [null, null, "open", "", 0],
      [null, null, "open", "", 1],
      [1, null, "plain", "top", undefined],
      [2, "Merged by itself", "auto", "merged", undefined],
      [3, "Change 3", "from", "f1", undefined],
      [4, "Change 3", "from", "f2", undefined],
      [5, "Change 3", "from", "s1", undefined],
    ]);
    expect(resultRows(parts, changes, choose({ description: "file", tags: "file", "body-2": "server" })).slice(0, 2).map((r) => [r.tag, r.text])).toEqual([["Change 1", "Description: file D"], ["Change 2", "Tags: b, a"]]);
    expect(resultRows({ fields: [], tags: { local: [], server: [] }, body: [] }, changesOf({ fields: [], tags: { local: [], server: [] }, body: [] }), choose({ tags: "file" }))[0]!.text).toBe("Tags: none");
    expect(resultRows(parts, changes, emptyChoices()).find((r) => r.n === 3)).toMatchObject({ tone: "open", open: 2 });
  });
});

describe("a marker left in a text", () => {
  it("stops a save from the person's own text or the whole result, and nothing else", () => {
    expect(hasMarker(changes, emptyChoices())).toBe(false);
    expect(hasMarker(changes, choose({ "body-2": "edit" }, { "body-2": "ok\n>>>>>>> server" }))).toBe(true);
    expect(hasMarker(changes, choose({ "body-2": "file" }, { "body-2": "<<<<<<< x" }))).toBe(false);
    expect(hasMarker(changes, choose({}, {}, "a\n=======\nb"))).toBe(true);
    expect(hasMarker(changes, choose({}, {}, "a ======= b"))).toBe(false);
  });
});

describe("the words a side added", () => {
  it("marks the words that are not in the text it is compared with, and never the spaces", () => {
    expect(wordMarks("Invoice PDFs are made by the worker", "Invoice PDFs are made by the worker on its own queue").filter((w) => w.added).map((w) => w.text)).toEqual(["on", "its", "own", "queue"]);
    expect(wordMarks("a b", "a b").some((w) => w.added)).toBe(false);
    expect(wordMarks("old words", "totally new").map((w) => [w.text, w.added])).toEqual([["totally", true], [" ", false], ["new", true]]);
  });
  it("marks nothing against an empty text or a pair too large to compare, and still returns the text", () => {
    expect(wordMarks("", "some text").map((w) => w.text).join("")).toBe("some text");
    const big = "w ".repeat(2100);
    expect(wordMarks(big, big + "x").some((w) => w.added)).toBe(false);
    expect(wordMarks(big, big + "x").map((w) => w.text).join("")).toBe(big + "x");
  });
});
