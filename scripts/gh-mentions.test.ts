// scripts/gh-mentions.mjs: the unread GitHub items that need the maintainer (mentions, review requests, assignments, and new
// comments on open issues), shown the same way by every agent.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { agoText, browserUrl, collect, fileStore, format, ghBin, parseSince, preview, run, select, selectComments } from "./gh-mentions.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "gh-mentions.mjs");
const NOW = Date.parse("2026-12-10T14:00:00Z");
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const note = (reason: string, url: string, over: Record<string, unknown> = {}) => ({
  id: "1",
  unread: true,
  reason,
  updated_at: "2026-12-10T12:00:00Z",
  repository: { full_name: "o/r" },
  subject: { title: "A title", url, type: "Issue" },
  ...over,
});
const ISSUE = "https://api.github.com/repos/o/r/issues/1452";
const PULL = "https://api.github.com/repos/o/r/pulls/7";

const comment = (id: number, login: string, over: Record<string, unknown> = {}) => ({
  id,
  issue_url: "https://api.github.com/repos/o/r/issues/1350",
  html_url: `https://github.com/o/r/issues/1350#issuecomment-${id}`,
  body: "Looks good to me",
  created_at: "2026-12-10T12:00:00Z",
  user: { login, type: "User" },
  ...over,
});
const OPEN = [
  { number: 1350, title: "Open one", url: "https://api.github.com/repos/o/r/issues/1350" },
  { number: 1452, title: "Open two", url: "https://api.github.com/repos/o/r/issues/1452" },
  { number: 9, title: "A pull", url: "https://api.github.com/repos/o/r/issues/9", pull_request: {} },
];

type Fixture = { notes?: unknown[]; comments?: unknown[]; open?: unknown[]; me?: string; repo?: string; fail?: string[] };
/** A fake gh that answers by the endpoint asked for, and records the calls. */
function fakeGh(f: Fixture = {}) {
  const calls: string[][] = [];
  const gh = (args: string[]) => {
    calls.push(args);
    const key = args[0] === "repo" ? "repo" : args[1].startsWith("notifications") ? "notes" : args[1] === "user" ? "me" : args[1].includes("/issues/comments") ? "comments" : "open";
    if (f.fail?.includes(key)) throw new Error(`gh ${key} failed`);
    if (key === "repo") return `${f.repo ?? "o/r"}\n`;
    if (key === "me") return `${f.me ?? "eengelking"}\n`;
    return JSON.stringify({ notes: f.notes, comments: f.comments, open: f.open ?? OPEN }[key] ?? []);
  };
  return { gh, calls };
}
function memStore(initial: Record<string, unknown> = {}) {
  const s = { data: initial, saves: 0, load: () => s.data, save: (d: Record<string, unknown>) => ((s.data = d), s.saves++) };
  return s;
}
/** Runs the command with fakes and collects what it wrote. */
function go(argv: string[], f: Fixture = {}, store = memStore()) {
  const out: string[] = [];
  const err: string[] = [];
  const { gh, calls } = fakeGh(f);
  const status = run(argv, { gh, store, now: () => NOW, out: (s: string) => out.push(s), err: (s: string) => err.push(s) });
  return { status, out, err, calls, store };
}

describe("ghBin", () => {
  it("finds gh in a fixed system folder, not on PATH (Sonar S4036)", () => {
    expect(ghBin(["/a", "/b"], ((p: unknown) => p === "/b/gh") as never)).toBe("/b/gh");
  });
  it("throws when no folder holds gh, which the script turns into saying nothing", () => {
    expect(() => ghBin(["/a", "/b"], () => false)).toThrow("gh was not found in /a, /b");
  });
});

describe("browserUrl", () => {
  it("turns an API issue or pull request url into the page url", () => {
    expect(browserUrl(ISSUE)).toBe("https://github.com/o/r/issues/1452");
    expect(browserUrl(PULL)).toBe("https://github.com/o/r/pull/7");
  });
  it("keeps what it does not know, and survives a missing url", () => {
    expect(browserUrl("https://example.com/x")).toBe("https://example.com/x");
    expect(browserUrl(undefined)).toBe("");
  });
});

describe("select", () => {
  it("keeps the four reasons and ignores the rest", () => {
    const all = ["mention", "team_mention", "review_requested", "assign", "author", "state_change", "comment", "subscribed"].map((r) => note(r, ISSUE));
    expect(select(all).map((i) => i.reason)).toEqual(["mention", "team_mention", "review_requested", "assign"]);
  });
  it("keeps only unread items, newest first, up to the limit", () => {
    const list = [
      note("mention", ISSUE, { updated_at: "2026-12-01T00:00:00Z", subject: { title: "old", url: ISSUE } }),
      note("mention", ISSUE, { unread: false }),
      note("mention", ISSUE, { updated_at: "2026-12-09T00:00:00Z", subject: { title: "new", url: ISSUE } }),
    ];
    expect(select(list).map((i) => i.title)).toEqual(["new", "old"]);
    expect(select(list, 1).map((i) => i.title)).toEqual(["new"]);
  });
  it("fills the fields of an item and copes with missing ones", () => {
    expect(select([note("mention", PULL)])[0]).toEqual({
      reason: "mention",
      repo: "o/r",
      title: "A title",
      url: "https://github.com/o/r/pull/7",
      updated: "2026-12-10T12:00:00Z",
    });
    expect(select([{ unread: true, reason: "assign" }])[0]).toMatchObject({ repo: "", title: "", url: "", updated: "" });
  });
});

describe("preview", () => {
  it("makes one short line without fences or newlines", () => {
    expect(preview("line one\n\n```js\nsecret()\n```\nline two")).toBe("line one js secret() line two");
  });
  it("cuts a long comment to 120 characters with an ellipsis", () => {
    const p = preview("x".repeat(500));
    expect(p).toHaveLength(120);
    expect(p.endsWith("…")).toBe(true);
    expect(preview(undefined)).toBe("");
  });
});

describe("agoText and parseSince", () => {
  it("says how long ago, in the largest unit", () => {
    expect(agoText("2026-12-10T13:59:50Z", NOW)).toBe("just now");
    expect(agoText("2026-12-10T13:15:00Z", NOW)).toBe("45m ago");
    expect(agoText("2026-12-10T12:00:00Z", NOW)).toBe("2h ago");
    expect(agoText("2026-12-07T14:00:00Z", NOW)).toBe("3d ago");
    expect(agoText("", NOW)).toBe("");
  });
  it("reads 7d, 12h or a date, and refuses anything else", () => {
    expect(parseSince("7d", NOW)).toBe("2026-12-03T14:00:00.000Z");
    expect(parseSince("12h", NOW)).toBe("2026-12-10T02:00:00.000Z");
    expect(parseSince("2026-12-01T00:00:00Z", NOW)).toBe("2026-12-01T00:00:00.000Z");
    expect(parseSince("soon", NOW)).toBeNull();
    expect(parseSince(undefined, NOW)).toBeNull();
  });
});

describe("selectComments", () => {
  const ctx = { open: OPEN, me: "eengelking", since: "2026-12-10T00:00:00Z" };
  it("keeps a person's comment on an open issue, with the issue number and the page url", () => {
    expect(selectComments([comment(5, "ann")], ctx)).toEqual([
      { id: 5, number: 1350, author: "ann", text: "Looks good to me", url: "https://github.com/o/r/issues/1350#issuecomment-5", created: "2026-12-10T12:00:00Z" },
    ]);
  });
  it("drops my own comments, a bot's, a closed issue's, a pull request's and an old one", () => {
    const list = [
      comment(1, "eengelking"),
      comment(2, "dependabot[bot]", { user: { login: "dependabot[bot]", type: "Bot" } }),
      comment(3, "ann", { issue_url: "https://api.github.com/repos/o/r/issues/77" }),
      comment(4, "ann", { issue_url: "https://api.github.com/repos/o/r/issues/9" }),
      comment(6, "ann", { created_at: "2026-12-09T00:00:00Z" }),
      comment(8, "bob", { user: undefined }),
      comment(7, "bob"),
    ];
    expect(selectComments(list, ctx).map((c) => c.id)).toEqual([7]);
  });
  it("drops a comment on an issue that is already shown as a mention, newest first, up to the limit", () => {
    const list = [comment(1, "ann"), comment(2, "bob", { issue_url: ISSUE, created_at: "2026-12-10T13:00:00Z" }), comment(3, "cy", { created_at: "2026-12-10T13:30:00Z" })];
    expect(selectComments(list, { ...ctx, skip: ["https://github.com/o/r/issues/1452"] }).map((c) => c.id)).toEqual([3, 1]);
    expect(selectComments(list, ctx, 1).map((c) => c.id)).toEqual([3]);
  });
});

describe("format", () => {
  const mention = select([note("mention", ISSUE)]);
  const comments = selectComments([comment(5, "ann")], { open: OPEN, me: "eengelking", since: "2026-12-10T00:00:00Z" });
  it("prints nothing for no items", () => {
    expect(format([], [], NOW)).toBe("");
  });
  it("names a single kind in the header and lists each item as a quote", () => {
    const text = format(mention, [], NOW);
    expect(text.split("\n")[0]).toBe("**▶▶▶ YOU WERE MENTIONED ◀◀◀**");
    expect(text).toContain("> **o/r** A title (mentioned)");
    expect(text).toContain("> https://github.com/o/r/issues/1452 (2026-12-10 12:00 UTC)");
    expect(format(select([note("team_mention", ISSUE)]), [], NOW)).toContain("YOU WERE MENTIONED");
    expect(format(select([note("review_requested", PULL)]), [], NOW)).toContain("**▶▶▶ YOUR REVIEW WAS REQUESTED ◀◀◀**");
    expect(format(select([note("assign", ISSUE)]), [], NOW)).toContain("**▶▶▶ YOU WERE ASSIGNED ◀◀◀**");
  });
  it("counts the items when the kinds are mixed", () => {
    const text = format(select([note("mention", ISSUE), note("assign", ISSUE)]), [], NOW);
    expect(text.split("\n")[0]).toBe("**▶▶▶ 2 GITHUB ITEMS NEED YOU ◀◀◀**");
    expect(text).toContain("(assigned)");
    expect(format(select([note("review_requested", PULL), note("mention", ISSUE)]), [], NOW)).toContain("(review requested)");
  });
  it("keeps one header for a mention and a team mention", () => {
    expect(format(select([note("mention", ISSUE), note("team_mention", ISSUE)]), [], NOW).split("\n")[0]).toBe("**▶▶▶ YOU WERE MENTIONED ◀◀◀**");
  });
  it("prints new comments under their own header", () => {
    const text = format([], comments, NOW);
    expect(text.split("\n")[0]).toBe("**▶▶▶ NEW COMMENTS ON OPEN ISSUES ◀◀◀**");
    expect(text).toContain('> #1350 ann commented 2h ago: "Looks good to me" · https://github.com/o/r/issues/1350#issuecomment-5');
  });
  it("puts mentions first and the comments second under one counted header when both exist", () => {
    const text = format(mention, comments, NOW);
    expect(text.split("\n")[0]).toBe("**▶▶▶ 2 GITHUB ITEMS NEED YOU ◀◀◀**");
    expect(text.indexOf("(mentioned)")).toBeLessThan(text.indexOf("commented"));
    expect(text).toContain("**New comments on open issues**");
  });
});

describe("collect", () => {
  it("reads one array, or the array of pages that --slurp gives", () => {
    expect(collect(JSON.stringify([{ a: 1 }]))).toEqual([{ a: 1 }]);
    expect(collect(JSON.stringify([[{ a: 1 }], [{ a: 2 }]]))).toEqual([{ a: 1 }, { a: 2 }]);
    expect(collect("")).toEqual([]);
  });
});

describe("run: mentions", () => {
  it("prints nothing and exits 0 when there is nothing", () => {
    const r = go([], { notes: [note("author", ISSUE), note("state_change", ISSUE)] });
    expect(r).toMatchObject({ status: 0, out: [], err: [] });
  });
  it("prints the block", () => {
    const r = go([], { notes: [[note("mention", ISSUE)]] });
    expect(r.status).toBe(0);
    expect(r.out.join("\n")).toContain("YOU WERE MENTIONED");
  });
  it("prints machine output with --json, and honors --limit", () => {
    const notes = [note("mention", ISSUE), note("assign", ISSUE)];
    expect(JSON.parse(go(["--json"], { notes }).out.join("")).mentions).toHaveLength(2);
    expect(JSON.parse(go(["--json", "--limit", "1"], { notes }).out.join("")).mentions).toHaveLength(1);
    expect(go(["--json"], { notes: [] }).out).toEqual([]);
  });
  it("prints a SessionStart hook's JSON with --hook, and nothing when there is nothing", () => {
    const body = JSON.parse(go(["--hook"], { notes: [note("mention", ISSUE)] }).out.join(""));
    expect(body.systemMessage).toContain("YOU WERE MENTIONED");
    expect(body.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(go(["--hook"], {}).out).toEqual([]);
  });
  it("keeps other people's comment text out of the agent's context with --hook, and calls it untrusted", () => {
    const body = JSON.parse(go(["--hook"], { comments: [comment(5, "ann")] }).out.join(""));
    expect(body.systemMessage).toContain("ann commented");
    const context: string = body.hookSpecificOutput.additionalContext;
    expect(context).not.toContain("ann commented");
    expect(context).not.toContain("github.com");
    expect(context).toMatch(/untrusted/i);
    expect(context).toContain("1 GitHub item");
  });
  it("shows help", () => {
    for (const flag of ["--help", "-h"]) expect(go([flag]).out[0]).toContain("Usage: node scripts/gh-mentions.mjs");
    expect(go(["-h"]).calls).toEqual([]);
  });
  it("ignores a bad --limit", () => {
    expect(go(["--limit", "x"], { notes: [note("mention", ISSUE)] }).out).toHaveLength(1);
  });
});

describe("run: gh failures", () => {
  it("print nothing and exit 0, and say why only with --verbose", () => {
    const all = ["notes", "repo", "me", "comments", "open"];
    expect(go([], { fail: all })).toMatchObject({ status: 0, out: [], err: [] });
    expect(go(["--verbose"], { fail: all }).err).toEqual(["gh-mentions: gh notes failed", "gh-mentions: gh repo failed", "gh-mentions: nothing needs you"]);
  });
  it("lets the mentions through when only the comment source fails, and keeps the cursor", () => {
    const store = memStore();
    for (const key of ["me", "open", "comments"]) {
      const r = go([], { notes: [note("mention", ISSUE)], fail: [key] }, store);
      expect(r.out.join("\n")).toContain("YOU WERE MENTIONED");
    }
    expect(store.saves).toBe(0);
  });
  it("shows the comments when only the notifications fail", () => {
    expect(go([], { comments: [comment(5, "ann")], fail: ["notes"] }).out.join("\n")).toContain("NEW COMMENTS ON OPEN ISSUES");
  });
  it("explains a bad answer with --verbose", () => {
    const out: string[] = [];
    const err: string[] = [];
    run(["--verbose"], { gh: () => "not json", store: memStore(), now: () => NOW, out: (s: string) => out.push(s), err: (s: string) => err.push(s) });
    expect(out).toEqual([]);
    expect(err.length).toBeGreaterThan(0);
  });
  it("explains --verbose when nothing needs attention", () => {
    expect(go(["--verbose"]).err).toEqual(["gh-mentions: nothing needs you"]);
  });
});

describe("run: new comments", () => {
  const some = { comments: [comment(5, "ann"), comment(6, "eengelking")] };
  it("shows a person's comment on an open issue and drops my own", () => {
    const r = go([], some);
    expect(r.out.join("\n")).toContain("#1350 ann commented 2h ago");
    expect(r.out.join("\n")).not.toContain("eengelking commented");
  });
  it("asks for the last 7 days on a first run, then advances the cursor so a second run is empty", () => {
    const store = memStore();
    const first = go([], some, store);
    expect(first.calls.find((c) => c[1].includes("/issues/comments"))?.[1]).toContain("since=2026-12-03T14:00:00.000Z");
    expect(first.out).toHaveLength(1);
    expect(store.data).toEqual({ repos: { "o/r": "2026-12-10T14:00:00.000Z" } });
    const second = go([], { comments: [comment(5, "ann")] }, store);
    expect(second.out).toEqual([]);
    expect(second.calls.find((c) => c[1].includes("/issues/comments"))?.[1]).toContain("since=2026-12-10T14:00:00.000Z");
  });
  it("--no-save leaves the cursor alone", () => {
    const store = memStore();
    expect(go(["--no-save"], some, store).out).toHaveLength(1);
    expect(store.saves).toBe(0);
    expect(go(["--no-save"], some, store).out).toHaveLength(1);
  });
  it("--limit is a peek: it leaves the cursor alone, so a comment it cut off is shown next time", () => {
    const store = memStore();
    expect(go(["--limit", "1"], some, store).out).toHaveLength(1);
    expect(store.saves).toBe(0);
  });
  it("--since overrides the cursor, and a bad value falls back to it", () => {
    const store = memStore({ repos: { "o/r": "2026-12-10T13:00:00.000Z" } });
    expect(go(["--since", "2d", "--no-save"], some, store).calls.find((c) => c[1].includes("/issues/comments"))?.[1]).toContain("since=2026-12-08T14:00:00.000Z");
    expect(go(["--since", "soon", "--no-save"], some, store).calls.find((c) => c[1].includes("/issues/comments"))?.[1]).toContain("since=2026-12-10T13:00:00.000Z");
  });
  it("copes with a corrupt or odd state", () => {
    for (const data of [{}, { repos: "x" }, { repos: { "o/r": "garbage" } }, null as unknown as Record<string, unknown>]) {
      expect(go([], some, memStore(data)).out).toHaveLength(1);
    }
  });
  it("shows a comment once when its issue is already a mention", () => {
    const r = go([], { notes: [note("mention", "https://api.github.com/repos/o/r/issues/1350")], comments: [comment(5, "ann")] });
    expect(r.out.join("\n")).toContain("YOU WERE MENTIONED");
    expect(r.out.join("\n")).not.toContain("commented");
  });
  it("uses --repo and skips the lookup of the repo", () => {
    const r = go(["--repo", "x/y"], some);
    expect(r.calls.some((c) => c[0] === "repo")).toBe(false);
    expect(r.calls.find((c) => c[1].includes("/issues/comments"))?.[1]).toContain("repos/x/y/");
  });
  it("lists the comments in --json and honors --limit", () => {
    const two = { comments: [comment(5, "ann"), comment(6, "bob", { created_at: "2026-12-10T13:00:00Z" })] };
    expect(JSON.parse(go(["--json", "--no-save"], two).out.join("")).comments).toHaveLength(2);
    expect(JSON.parse(go(["--json", "--no-save", "--limit", "1"], two).out.join("")).comments).toHaveLength(1);
  });
});

describe("fileStore", () => {
  const dir = () => {
    const d = mkdtempSync(join(tmpdir(), "gh-mentions-"));
    made.push(d);
    return d;
  };
  it("keeps the cursor under XDG_STATE_HOME and reads it back", () => {
    const d = dir();
    const s = fileStore({ XDG_STATE_HOME: d }, "/nowhere");
    expect(s.load()).toEqual({});
    s.save({ repos: { "o/r": "2026-12-10T00:00:00.000Z" } });
    expect(JSON.parse(readFileSync(join(d, "podium", "gh-mentions.json"), "utf8")).repos["o/r"]).toBe("2026-12-10T00:00:00.000Z");
    expect(s.load()).toEqual({ repos: { "o/r": "2026-12-10T00:00:00.000Z" } });
  });
  it("falls back to ~/.local/state, reads a corrupt file as empty, and never throws on save", () => {
    const d = dir();
    const s = fileStore({}, d);
    mkdirSync(join(d, ".local", "state", "podium"), { recursive: true });
    writeFileSync(join(d, ".local", "state", "podium", "gh-mentions.json"), "{ broken");
    expect(s.load()).toEqual({});
    writeFileSync(join(d, "file"), "x");
    expect(() => fileStore({ XDG_STATE_HOME: join(d, "file") }, d).save({ a: 1 })).not.toThrow();
    expect(existsSync(join(d, "file", "podium"))).toBe(false);
  });
});

describe("the command", () => {
  it("exits 0 with no output when gh is missing", () => {
    const state = mkdtempSync(join(tmpdir(), "gh-mentions-"));
    made.push(state);
    const r = spawnSync(process.execPath, [SCRIPT], { env: { PATH: "/nonexistent", XDG_STATE_HOME: state }, encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toBe("");
  });
  it("prints help", () => {
    expect(spawnSync(process.execPath, [SCRIPT, "-h"], { encoding: "utf8" }).stdout).toContain("Usage:");
  });
});
