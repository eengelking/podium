// The sign-in changing hands under what a person has open (#1547): My usage, the Respond window, the orchestrator page's stored Activity, report texts, file diffs and
// replay. The whole of Root is drawn, with the server faked at `fetch`; every read of a person's content answers with the name of whoever is signed in, so a leftover is
// a name. No fix may read anything again by itself: a read is recorded, and told, when a person asks for it, so the reads made are counted too.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Root } from "../Root";
import { makeAgent, makeRecording, makeSession, makeState } from "./fixtures";
import type { StateBody } from "./types";

const AT = Date.UTC(2026, 10, 26, 14, 2);
const SLOW = { timeout: 5_000 };

class FakeStream {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}

const person = (name: string, id: number, admin = false) => ({ enabled: true, signedIn: true, name, id, admin, myUsage: true });
const SAM = person("Sam", 3);
const KIT = person("Kit", 4);
const PAT = person("Pat", 5, true);
const NOBODY = { enabled: true, signedIn: false, name: null as unknown as string, id: null as unknown as number, admin: false, myUsage: true };
let me = SAM;
const tag = () => (me.name ?? "nobody").toLowerCase();
let features: Record<string, boolean> = {};
let calls: string[] = [];
const made = (re: RegExp) => calls.filter((c) => re.test(c)).length;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const session = () =>
  makeSession({
    id: "s1",
    name: "api-refactor",
    reporterVersion: "1.9.0",
    owner: "Sam",
    ownerId: 3,
    status: "waiting",
    waitReason: "question",
    activityFeed: true,
    fileDiff: true,
    asks: [{ id: "q1", kind: "question", agentId: null, openedAt: AT, count: 1, state: "open" }],
    respond: { level: "full", accepts: ["question", "message"], limits: [] },
    adminRespond: true,
    agents: [makeAgent({ promptChars: 900 })],
    files: { files: [{ path: "src/routes.ts", status: "modified", added: 2, removed: 1, from: null, rev: "1" }], total: 1, added: 2, removed: 1, since: "start" },
    recording: makeRecording({ startedBy: "Sam" }),
  } as never);

const report = () => ({
  report: "spend",
  from: "2026-11-01",
  to: "2026-11-26",
  by: "day",
  tz: "UTC",
  basedOn: "rollups and live",
  oldestDay: "2026-03-02",
  partial: false,
  columns: [
    { key: "period", label: "Period", unit: "date" },
    { key: "key", label: "Model", unit: "text" },
    { key: "sessions", label: "Sessions", unit: "count" },
  ],
  rows: [{ period: "2026-11-05", key: `${tag()}-model`, sessions: 3 }],
  total: { sessions: 3 },
});

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  const url = String(input).replace("/api/fleet/respond", "");
  calls.push(`${method} ${url}`);
  if (method !== "GET") return answer({ ok: true });
  if (url === "/api/fleet/state") return answer(makeState({ features, sessions: [session()] } as Partial<StateBody>));
  if (url === "/me") return answer(me);
  if (url.startsWith("/usage/")) return answer(report());
  if (url.startsWith("/api/fleet/sessions/s1/agents/") && url.includes("/activity?")) {
    if (!me.signedIn) return answer({ ok: false, error: "sign in" }, 401);
    return answer({ live: true, since: 1, entries: [], background: [], history: { policy: "all", total: 1, since: AT, keptUntil: null, canRead: true, owner: "Sam" } });
  }
  if (url.startsWith("/sessions/s1/activity-history")) return answer({ entries: [{ seq: 1, at: AT, kind: "text", text: `${tag()}-stored-words` }], olderBefore: null, total: 1, since: AT, keptUntil: null });
  if (url === "/api/fleet/sessions/s1/agents/a1/text") return answer({ prompt: `${tag()}-prompt-words`, answer: null });
  if (url.startsWith("/sessions/s1/files/diff")) return answer({ path: "src/routes.ts", status: "ok", text: `@@ -1 +1 @@\n-old\n+${tag()}-diff-words`, truncated: false, shownLines: 3, totalLines: 3, redactions: 0, base: "abc123" });
  if (url === "/sessions/s1/asks/q1")
    return answer({ ask: { id: "q1", kind: "question", agentId: null, openedAt: AT, questions: [{ question: `${tag()}-question-words?`, header: "Pick", options: [{ label: "Yes" }, { label: "No" }], multiSelect: false }] }, state: "open", delivery: null, closed: null, lastSeenAt: AT });
  if (url === "/sessions/s1/recording")
    return answer({ entries: [{ n: 1, seq: 1, loop: "@orchestrator", at: AT, kind: "text", text: `${tag()}-recorded-words` }], olderBefore: null, total: 1, grant: { state: "recording", consent: { owner: true }, loops: ["@orchestrator"], limit: null, startedBy: "Sam", startedAt: AT, stoppedBy: null, stoppedAt: null, keptUntil: null, bytes: 10 }, loops: [{ loop: "@orchestrator", name: "api-refactor", recorded: true }], owner: "Sam", ownerId: 3 });
  if (url === "/session-reads" || url === "/recording-reads") return answer({ serverTime: Date.now(), readers: {}, sessions: {} });
  if (url === "/request-reads") return answer({ ok: true, serverTime: AT, records: [] });
  if (url === "/group-notices") return answer({ ok: true, serverTime: AT, total: 0, notices: [] });
  return answer({}, 404);
}

beforeEach(() => {
  me = SAM;
  calls = [];
  features = { "activity-feed": true, respond: true, "file-diff": true, "session-recording": true, "my-usage": true };
  localStorage.clear();
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "#/");
});

/** The tab is hidden and shown again, which asks the server who is signed in (#1054) without leaving the page. */
async function signInDirectly(who: typeof SAM) {
  me = who;
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const v of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(v);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  }
  visibility.mockRestore();
}

const open = (hash: string) => {
  window.history.replaceState(null, "", hash);
  render(<Root />);
};
const shows = (what: RegExp) => vi.waitFor(() => expect(document.body.textContent).toMatch(what), SLOW);
const gone = (what: RegExp) => vi.waitFor(() => expect(document.body.textContent).not.toMatch(what), SLOW);
const press = async (name: RegExp | string) => fireEvent.click((await screen.findAllByRole("button", { name }, SLOW))[0]!);

describe("My usage, when another person signs in directly", () => {
  it("drops the figures of the one before and reads the next person's", async () => {
    open("#/me/usage");
    await shows(/sam-model/);
    await signInDirectly(KIT);
    await gone(/sam-model/);
    await shows(/kit-model/);
  });
});

describe("the orchestrator page, when another person signs in directly", () => {
  it("drops the stored Activity read for the one before, and reads none for the next by itself", async () => {
    open("#/?open=s1");
    await press(/Map call sites/);
    await shows(/sam-stored-words/);
    const reads = made(/activity-history/);
    await signInDirectly(PAT);
    await gone(/sam-stored-words/);
    expect(document.body.textContent).not.toMatch(/pat-stored-words/);
    expect(made(/activity-history/)).toBe(reads);
  });

  it("drops it too when the one before signs out", async () => {
    open("#/?open=s1");
    await press(/Map call sites/);
    await shows(/sam-stored-words/);
    await signInDirectly(NOBODY);
    await gone(/sam-stored-words/);
  });

  it("reads none for another who signs in after the one before signed out", async () => {
    open("#/?open=s1");
    await press(/Map call sites/);
    await shows(/sam-stored-words/);
    await signInDirectly(NOBODY);
    await gone(/sam-stored-words/);
    const reads = made(/activity-history/);
    const asks = made(/\/activity\?/);
    await signInDirectly(PAT);
    // The live feed has been asked again as the newcomer, which is when stored pages would be read.
    await vi.waitFor(() => expect(made(/\/activity\?/)).toBeGreaterThan(asks), SLOW);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(made(/activity-history/)).toBe(reads);
    expect(document.body.textContent).not.toMatch(/pat-stored-words/);
  });

  it("closes an agent's full task prompt", async () => {
    open("#/?open=s1");
    await press(/Map call sites/);
    await press(/Task prompt/);
    await shows(/sam-prompt-words/);
    const reads = made(/\/text/);
    await signInDirectly(PAT);
    await gone(/sam-prompt-words/);
    expect(screen.queryByRole("dialog", { name: "Task prompt" })).toBeNull();
    expect(made(/\/text/)).toBe(reads);
  });

  it("closes an open file diff", async () => {
    open("#/?open=s1");
    await press(/^Files/).catch(async () => fireEvent.click(await screen.findByRole("tab", { name: /Files/ }, SLOW)));
    await press(/Open diff of/);
    await shows(/sam-diff-words/);
    const reads = made(/files\/diff/);
    await signInDirectly(KIT);
    await gone(/sam-diff-words/);
    expect(made(/files\/diff/)).toBe(reads);
  });
});

describe("a replay, when another person signs in directly", () => {
  it("drops the recording read for the one before, and opens it again for nobody by itself", async () => {
    open("#/?open=s1&replay");
    await shows(/sam-recorded-words/);
    const reads = made(/\/recording$/);
    await signInDirectly(PAT);
    await gone(/sam-recorded-words/);
    expect(document.body.textContent).not.toMatch(/pat-recorded-words/);
    await shows(/Open this recording again/);
    expect(made(/\/recording$/)).toBe(reads);
    await press("Open recording");
    await shows(/pat-recorded-words/);
    expect(made(/\/recording$/)).toBe(reads + 1);
  });

  it("opens it for nobody by itself when a read still out at the sign-out is refused", async () => {
    let refuse: (r: Response) => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (!String(input).endsWith("/sessions/s1/recording") || made(/\/recording$/)) return server(input, init);
        calls.push(`GET ${String(input)}`);
        return new Promise<Response>((r) => (refuse = r));
      }),
    );
    open("#/?open=s1&replay");
    await vi.waitFor(() => expect(made(/\/recording$/)).toBe(1), SLOW);
    // The page knows who is signed in before they leave.
    await vi.waitFor(() => expect(screen.queryAllByText("Sam").length).toBeGreaterThan(0), SLOW);
    await signInDirectly(NOBODY);
    await shows(/Open this recording again/);
    await act(async () => refuse(answer({ ok: false, error: "sign in" }, 401)));
    await signInDirectly(PAT);
    await act(async () => void (await new Promise((r) => setTimeout(r, 50))));
    expect(made(/\/recording$/)).toBe(1);
  });
});

/** The Respond window, opened from the band by the owner, with words typed and not sent. */
async function respondOpen() {
  open("#/?open=s1");
  await press(/^Respond/);
  await shows(/sam-question-words/);
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox", { name: /Message to/ }), { target: { value: "words only Sam typed" } });
}
const draft = () => screen.queryByDisplayValue("words only Sam typed");

describe("the Respond window, when the sign-in changes hands", () => {
  it("closes when another person signs in directly, with nothing read for them", async () => {
    await respondOpen();
    const reads = made(/asks\/q1/);
    await signInDirectly(PAT);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SLOW);
    expect(draft()).toBeNull();
    expect(document.body.textContent).not.toMatch(/sam-question-words/);
    expect(made(/asks\/q1/)).toBe(reads);
  });

  it("closes when another person signs in after the one before signed out", async () => {
    await respondOpen();
    await signInDirectly(NOBODY);
    await gone(/sam-question-words/);
    await signInDirectly(PAT);
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), SLOW);
    expect(draft()).toBeNull();
  });

  it("stays, with its words, when the same person signs in again", async () => {
    await respondOpen();
    await signInDirectly(NOBODY);
    await gone(/sam-question-words/);
    await signInDirectly(SAM);
    await shows(/sam-question-words/);
    expect(draft()).not.toBeNull();
  });

  it("stays when a person with no sign-in signs in inside it", async () => {
    me = NOBODY;
    open("#/?open=s1");
    await press(/^Respond/);
    await vi.waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument(), SLOW);
    await signInDirectly(SAM);
    await shows(/sam-question-words/);
    await act(async () => undefined);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
