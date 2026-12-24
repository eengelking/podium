// scripts/epic-status.mjs: where an epic stands, from GitHub and the worktrees, with the drift against the epic's own table.
import { describe, expect, it } from "vitest";
import { claimNames, claims, classify, format, parseEpic, refs, run } from "./epic-status.mjs";

const BODY = `# Epic: a thing

| Release | Child | Feature | Depends on, and order |
|---|---|---|---|
| v1 | #10 | Spike | none (done) |
| v1 | #11 | Chat | #10 |

| Wave | Issue | What | Depends on | Parallel? | DONE |
|---|---|---|---|---|---|
| 1 | #20 | Mockups | none | Yes | X |
| 2 | #21 | Schema | #20 | Serial (\`db\`) | |
| 2 | #22 | Second schema | #20 | Serial (\`db\`) | |
| 3 | #23 | UI | #21, #22 (merged) | Yes | |
| 3 | #24, #25 | Pair | #20 | Yes | X |
| 4 | #26 | Self | #26 | Yes | |

## Checklist

- [x] #20
- [ ] #21
- [x] #24
- [ ] #25
* [X] #22
`;

const issue = (state: string, labels: string[] = [], title = "t") => ({ state, labels, title });
const ISSUES = new Map([
  [10, issue("CLOSED")],
  [11, issue("OPEN")],
  [20, issue("CLOSED")],
  [21, issue("OPEN", ["db"], "Schema")],
  [22, issue("OPEN", ["db"], "Second schema")],
  [23, issue("OPEN")],
  [24, issue("OPEN")],
  [25, issue("CLOSED")],
  [26, issue("OPEN")],
]);

describe("parseEpic", () => {
  const epic = parseEpic(BODY);
  it("reads the issue and depends columns of every table that has both, whatever the column is called", () => {
    expect(epic.children.map((c) => c.number)).toEqual([10, 11, 20, 21, 22, 23, 24, 25, 26]);
    expect(epic.children.find((c) => c.number === 11)?.depends).toEqual([10]);
    expect(epic.children.find((c) => c.number === 10)?.depends).toEqual([]);
  });
  it("reads the wave, the serial mark and the done cell", () => {
    const c21 = epic.children.find((c) => c.number === 21);
    expect(c21).toMatchObject({ wave: "2", serial: true, marked: false });
    expect(epic.children.find((c) => c.number === 20)).toMatchObject({ serial: false, marked: true });
  });
  it("gives each issue of a row that names two the same row, and drops a self reference", () => {
    expect(epic.children.find((c) => c.number === 25)?.depends).toEqual([20]);
    expect(epic.children.find((c) => c.number === 26)?.depends).toEqual([]);
  });
  it("reads the checklist, both bullet styles and both cases of x", () => {
    expect([...epic.checked].sort()).toEqual([20, 22, 24]);
    expect([...epic.unchecked].sort()).toEqual([21, 25]);
  });
  it("reads a long run of blanks in linear time, in a table row and in the checklist (Sonar S8786)", () => {
    const timed = (body: string) => {
      const start = performance.now();
      parseEpic(body);
      return performance.now() - start;
    };
    // The old patterns backtracked over the whole run: about 0.4 s for each of these on a fast machine, and under 1 ms once fixed.
    expect(timed("|\n|" + " ".repeat(20000) + "x")).toBeLessThan(150);
    expect(timed(" \n".repeat(20000))).toBeLessThan(150);
  });
  it("finds nothing in a body with no such table", () => {
    expect(parseEpic("no table\n| a | b |\n|---|---|\n| 1 | 2 |").children).toEqual([]);
  });
});

describe("claims and refs", () => {
  it("matches an issue number only as a whole word of a branch or worktree name", () => {
    expect(claims("issue/1515-pin-becomes-memory", 1515)).toBe(true);
    expect(claims("issue-1515-pin", 1515)).toBe(true);
    expect(claims("hotfix/15-x", 15)).toBe(true);
    expect(claims("issue/1515-pin", 15)).toBe(false);
    expect(claims("feat/epic-skills", 15)).toBe(false);
  });
  it("lists the numbers in a text", () => {
    expect(refs("#1, then #22 and (#3)")).toEqual([1, 22, 3]);
  });
});

describe("classify", () => {
  const epic = parseEpic(BODY);
  it("says done, in progress, ready, blocked and db slot, and names what a blocked issue waits for", () => {
    const r = classify(epic, ISSUES, ["issue/21-schema"]);
    const by = Object.fromEntries(r.children.map((c) => [c.number, c]));
    expect(by[20].status).toBe("DONE");
    expect(by[21].status).toBe("IN PROGRESS");
    expect(by[22].status).toBe("DB SLOT");
    expect(by[23]).toMatchObject({ status: "BLOCKED", waitingFor: [21, 22] });
    expect(by[24].status).toBe("READY");
    expect(by[11].status).toBe("READY");
  });
  it("frees the db slot when no db issue is claimed", () => {
    const r = classify(epic, ISSUES, ["issue/23-ui"]);
    expect(r.children.find((c) => c.number === 22)?.status).toBe("READY");
    expect(r.children.find((c) => c.number === 23)?.status).toBe("IN PROGRESS");
  });
  it("does not treat a closed issue as claimed, and an unknown dependency as open", () => {
    const r = classify(parseEpic("| Issue | Depends on |\n|---|---|\n| #1 | #99 |"), new Map([[1, issue("OPEN")]]), ["issue/99-x"]);
    expect(r.children[0].status).toBe("BLOCKED");
  });
  it("lists the drift between the epic and GitHub", () => {
    const { drift } = classify(epic, ISSUES, []);
    expect(drift).toEqual([
      "#22 is ticked in the checklist but is open",
      "#24 is marked done in the table but is open",
      "#24 is ticked in the checklist but is open",
      "#25 is closed but its checklist box is not ticked",
    ]);
    const closed = new Map(ISSUES).set(21, issue("CLOSED", ["db"]));
    expect(classify(epic, closed, []).drift).toContain("#21 is closed but its DONE cell in the table is empty");
  
  });
});

describe("format and claimNames", () => {
  it("shows the next move first and the drift last", () => {
    const text = format(7, classify(parseEpic(BODY), ISSUES, ["issue/21-schema"]));
    expect(text.split("\n")[0]).toBe("Epic #7: 3 of 9 done");
    expect(text.indexOf("IN PROGRESS")).toBeLessThan(text.indexOf("READY"));
    expect(text).toContain("#23  wave 3  t");
  });
  it("says so when there is no drift", () => {
    expect(format(1, { children: [], drift: [] })).toContain("No drift");
  });
  it("takes the branch and the folder name of every worktree and the head of every open PR", () => {
    const porcelain = "worktree /r\nbranch refs/heads/development\n\nworktree /r/.claude/worktrees/issue-5-x\nbranch refs/heads/issue/5-x\n";
    expect(claimNames(porcelain, [{ headRefName: "issue/6-y" }, {}])).toEqual(["/r".split("/").pop(), "development", "issue-5-x", "issue/5-x", "issue/6-y", ""]);
  });
  it("also takes the branches pushed to origin", () => {
    expect(claimNames("", [], "abc123\trefs/heads/issue/7-z\nnot a ref line\ndef456\trefs/heads/development")).toEqual(["issue/7-z", "development"]);
  });
});

describe("run", () => {
  const gh = (args: string[]) => {
    if (args[0] === "issue" && args[1] === "view") return JSON.stringify({ body: BODY });
    if (args[0] === "issue") return JSON.stringify([...ISSUES].map(([number, i]) => ({ number, state: i.state, title: i.title, labels: i.labels.map((name) => ({ name })) })));
    return JSON.stringify([{ headRefName: "issue/23-ui" }]);
  };
  const io = (over: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, io: { gh, git: (a: string[]) => (a[0] === "ls-remote" ? "x\trefs/heads/issue/24-pair" : ""), out: (s: string) => out.push(s), err: (s: string) => err.push(s), ...over } };
  };
  it("prints the status, or the JSON with --json", () => {
    const a = io();
    expect(run(["7"], a.io)).toBe(0);
    expect(a.out[0]).toContain("IN PROGRESS (2)");
    const b = io();
    expect(run(["7", "--json", "--repo", "o/r"], b.io)).toBe(0);
    expect(JSON.parse(b.out[0]).children.length).toBe(9);
  });
  it("prints its help, and asks for an epic number", () => {
    const a = io();
    expect(run(["--help"], a.io)).toBe(0);
    expect(a.out[0]).toContain("Usage:");
    const b = io();
    expect(run([], b.io)).toBe(2);
  });
  it("counts a branch pushed to origin as a claim, and carries on when origin cannot be reached", () => {
    const a = io();
    run(["7", "--json"], a.io);
    expect(JSON.parse(a.out[0]).children.find((c: { number: number }) => c.number === 24).status).toBe("IN PROGRESS");
    const b = io({ git: (x: string[]) => { if (x[0] === "ls-remote") throw new Error("no origin"); return ""; } });
    expect(run(["7", "--json"], b.io)).toBe(0);
    expect(JSON.parse(b.out[0]).children.find((c: { number: number }) => c.number === 24).status).toBe("READY");
  });
  it("fails with a message when the epic has no table or gh fails", () => {
    const a = io({ gh: () => JSON.stringify({ body: "nothing" }) });
    expect(run(["7"], a.io)).toBe(1);
    expect(a.err[0]).toContain("no table");
    const b = io({ gh: () => { throw new Error("offline"); } });
    expect(run(["7"], b.io)).toBe(1);
    expect(b.err[0]).toContain("offline");
  });
});
