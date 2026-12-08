// The console around every page (#1547): one stream and one sign-in in a tab, and every notice on every page, whether or not the page it concerns was ever opened. The
// whole of Root is drawn, with the server faked at `fetch` and `EventSource`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Root } from "../Root";
import { raiseNotice } from "./components/noticeStore";
import { makeSession, makeState } from "./fixtures";
import type { StateBody } from "./types";

const AT = Date.UTC(2026, 10, 26, 14, 2);
const SLOW = { timeout: 10_000 };

const streams: FakeStream[] = [];
class FakeStream {
  onerror = null;
  readyState = 1;
  closed = false;
  listeners = new Map<string, (ev: MessageEvent) => void>();
  constructor(readonly url: string) {
    streams.push(this);
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    this.listeners.set(type, fn);
  }
  close() {
    this.closed = true;
  }
}

const STATE: Partial<StateBody> = {
  features: { "peer-messaging": true },
  sessions: [makeSession({ id: "s1", name: "api-refactor" }), makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: 1, costUsd: 1.5 })],
  wall: { notices: { "background-sessions": true }, showBackgroundSessions: false, cardTitleMachine: false, update: { latest: "9.9.9", url: "https://example.com/r" } },
};
const GROUP = { id: 1, groupId: 1, group: "platform-team", personName: "Sam", byName: "Dana", byAdmin: true, at: AT, action: "added", kind: "member", severity: "info", closeOnly: false };
const CREDENTIAL = { id: "c1", kind: "token_rotated", at: AT, byName: "Dana", firstUsedAt: null, firstUsedDetail: null, personName: "Sam", mine: true, projects: [] };
const CONCLUDED = { id: "dm:a|b@1", thread: "dm:a|b", agent: "Tester", with: ["claude-dashboard"], at: AT };

/** What a request that changes something answers; the tests that want a failure set it. */
let writes = 200;
let state: Partial<StateBody> = STATE;
let credentials: unknown[] = [CREDENTIAL];
let groups: unknown[] = [GROUP];
let concludedList: unknown[] = [CONCLUDED];
const SAM = { enabled: true, signedIn: true, name: "Sam", id: 3, admin: false };
const KIT = { enabled: true, signedIn: true, name: "Kit", id: 4, admin: false };
const NOBODY = { enabled: true, signedIn: false, name: null, id: null, admin: false };
/** Who the server says is signed in; null is a server that cannot be reached. */
let me: object | null = SAM;
const asked: string[] = [];

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  asked.push(url);
  if ((init?.method ?? "GET") !== "GET") return answer({ ok: writes === 200 }, writes);
  if (url === "/api/fleet/state") return answer(makeState(state));
  if (url === "/api/fleet/respond/me") return me ? answer(me) : answer({}, 500);
  if (url === "/api/fleet/respond/group-notices") return answer({ ok: true, serverTime: AT, total: groups.length, notices: groups });
  if (url.startsWith("/api/fleet/respond/credentials")) return answer({ serverTime: AT, notices: credentials, history: { total: 0, page: 1, pageSize: 25, rows: [] } });
  if (url === "/api/fleet/respond/chat/concluded") return answer({ ok: true, concluded: concludedList });
  return answer({}, 404);
}

beforeEach(() => {
  streams.length = 0;
  asked.length = 0;
  writes = 200;
  state = STATE;
  credentials = [CREDENTIAL];
  groups = [GROUP];
  concludedList = [CONCLUDED];
  me = SAM;
  localStorage.clear();
  vi.stubGlobal("EventSource", FakeStream);
  vi.stubGlobal("fetch", vi.fn(server));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "#/");
});

const go = async (hash: string) => {
  await act(async () => {
    window.history.pushState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
};
const openList = async () => {
  fireEvent.click(await screen.findByTestId("notice-bell", {}, SLOW));
  return within(screen.getByRole("dialog", { name: "Notifications" }));
};
const closeList = () => fireEvent.click(screen.getByRole("button", { name: "Close notifications" }));

/** Every notice that is not about one page, as a person signed in with all of them owed sees it. */
async function expectEveryNotice() {
  const list = await openList();
  expect(await list.findByText(/Podium 9\.9\.9 is available/, {}, SLOW)).toBeInTheDocument();
  expect(list.getByText(/1 background session hidden/)).toBeInTheDocument();
  expect(await list.findByTestId("group-notice", {}, SLOW)).toHaveTextContent("platform-team");
  expect(await list.findByTestId("credential-notice", {}, SLOW)).toHaveTextContent("rotated your console token");
  expect(await list.findByText("Tester ended.", {}, SLOW)).toBeInTheDocument();
  closeList();
}

// Two defects the page-by-page mounting had. Each test uses only what is on screen with one notice, so it ran against the code before the fix and failed there.
describe("a notice does not depend on the page that is open", () => {
  it.each(["#/history", "#/admin"])("tells of a group channel change on %s", async (hash) => {
    state = { sessions: [makeSession()] };
    credentials = [];
    window.history.replaceState(null, "", hash);
    render(<Root />);
    expect(await screen.findByTestId("group-notice", {}, { timeout: 3000 })).toHaveTextContent("platform-team");
  });

  it("keeps the confirmation of a closed notice when its own link to Admin > Settings is followed", async () => {
    state = { sessions: [makeSession()], wall: { notices: {}, showBackgroundSessions: false, cardTitleMachine: false, update: { latest: "9.9.9", url: "https://example.com/r" } } };
    credentials = [];
    groups = [];
    window.history.replaceState(null, "", "#/");
    render(<Root />);
    fireEvent.click(await screen.findByRole("button", { name: "Close notice: Update available" }, SLOW));
    const link = await screen.findByRole("link", { name: /Open Admin > Settings/ });
    await go(link.getAttribute("href")!);
    expect(await screen.findByRole("main", { name: "Admin" }, SLOW)).toBeInTheDocument();
    expect(screen.getByText("Notice dismissed")).toBeInTheDocument();
  });
});

describe("the notices on every page", () => {
  it.each(["#/history", "#/admin", "#/chat", "#/me/reporters", "#/me/usage", "#/board", "#/"])("shows each on %s opened first, over one stream", async (hash) => {
    window.history.replaceState(null, "", hash);
    render(<Root />);
    await expectEveryNotice();
    expect(streams).toHaveLength(1);
  });

  it("keeps the one stream, and the notices, from page to page, asking who is signed in again as it goes", async () => {
    window.history.replaceState(null, "", "#/");
    render(<Root />);
    await expectEveryNotice();
    const asks = () => asked.filter((u) => u === "/api/fleet/respond/me").length;
    const first = asks();
    await go("#/history");
    await expectEveryNotice();
    expect(asks()).toBeGreaterThan(first);
    await go("#/admin");
    await expectEveryNotice();
    await go("#/board");
    await expectEveryNotice();
    expect(streams).toHaveLength(1);
    expect(streams[0]!.closed).toBe(false);
  });

  it.each(["#/history", "#/admin", "#/chat", "#/me/usage", "#/"])("says on %s what a notice's control could not do", async (hash) => {
    writes = 500;
    window.history.replaceState(null, "", hash);
    render(<Root />);
    const list = await openList();
    fireEvent.click(await list.findByRole("button", { name: "Show them" }, SLOW));
    expect(await list.findByText("Could not change the setting: HTTP 500. Try again.")).toBeInTheDocument();
    closeList();
    // The page's own status line says it too, once the list is gone.
    expect(screen.getByText("Could not change the setting: HTTP 500. Try again.")).toBeInTheDocument();
  });

  it("says when a wall notice or a concluded message could not be closed, and keeps it", async () => {
    writes = 500;
    window.history.replaceState(null, "", "#/history");
    render(<Root />);
    const list = await openList();
    fireEvent.click(await list.findByRole("button", { name: "Close notice: Background sessions" }, SLOW));
    expect(await list.findByText("Could not close the notice: HTTP 500. Try again.")).toBeInTheDocument();
    fireEvent.click(await list.findByRole("button", { name: "Close notice: Concluded direct messages" }, SLOW));
    expect(await list.findByText(/Could not close the notice: .+\. Try again\./)).toBeInTheDocument();
    expect(list.getByText("Tester ended.")).toBeInTheDocument();
  });
});

/** The tab is hidden and shown again, which asks the server who is signed in (#1054) without leaving the page. */
const askWhoAgain = async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const v of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(v);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  }
  visibility.mockRestore();
};
const raised = () => act(() => raiseNotice({ id: "stopped-reading", severity: "info", name: "Stopped reading", body: "Dana gets a line for this read.", onClose: () => undefined }, 600_000));
const nothingOwed = () => {
  groups = [];
  credentials = [];
  concludedList = [];
};

describe("nothing raised for one sign-in is left for the next", () => {
  const quiet = async (who: object) => {
    me = who;
    state = { sessions: [makeSession()] };
    nothingOwed();
    render(<Root />);
    await screen.findByTestId("notice-bell", {}, SLOW);
    await vi.waitFor(() => expect(asked).toContain("/api/fleet/respond/me"));
    await act(async () => undefined);
  };

  it.each([
    ["signs out or expires", SAM, NOBODY],
    ["is another person", SAM, KIT],
    ["signs in on a tab nobody was signed in on", NOBODY, KIT],
  ])("drops a raised notice when whoever is signed in %s", async (_what, before, after) => {
    await quiet(before);
    raised();
    expect(screen.getByText("Dana gets a line for this read.")).toBeInTheDocument();
    me = after;
    await askWhoAgain();
    await vi.waitFor(() => expect(screen.queryByText("Dana gets a line for this read.")).toBeNull());
  });

  it("keeps a raised notice while the sign-in is the same, and while the server cannot say", async () => {
    await quiet(SAM);
    raised();
    await askWhoAgain();
    me = null;
    await askWhoAgain();
    me = SAM;
    await askWhoAgain();
    expect(screen.getByText("Dana gets a line for this read.")).toBeInTheDocument();
  });

  it("closes the list and clears the status line", async () => {
    writes = 500;
    render(<Root />);
    const list = await openList();
    fireEvent.click(await list.findByRole("button", { name: "Show them" }, SLOW));
    await list.findByText("Could not change the setting: HTTP 500. Try again.");
    me = NOBODY;
    await askWhoAgain();
    await vi.waitFor(() => expect(screen.queryByRole("dialog", { name: "Notifications" })).toBeNull());
    expect(screen.queryByText("Could not change the setting: HTTP 500. Try again.")).toBeNull();
  });

  it("drops the confirmation of what the one before closed", async () => {
    render(<Root />);
    const list = await openList();
    fireEvent.click(await list.findByRole("button", { name: "Close notice: Concluded direct messages" }, SLOW));
    expect(await list.findByText("Notice dismissed")).toBeInTheDocument();
    closeList();
    me = NOBODY;
    await askWhoAgain();
    await vi.waitFor(() => expect(screen.queryByText("Notice dismissed")).toBeNull());
  });

  it("shows the next person none of the notices read for the one before, with no signal from the stream", async () => {
    render(<Root />);
    await expectEveryNotice();
    nothingOwed();
    me = KIT;
    await askWhoAgain();
    const list = await openList();
    await vi.waitFor(() => expect(list.queryByTestId("group-notice")).toBeNull());
    expect(list.queryByTestId("credential-notice")).toBeNull();
    expect(list.queryByText("Tester ended.")).toBeNull();
    // What is not anyone's own stays.
    expect(list.getByText(/Podium 9\.9\.9 is available/)).toBeInTheDocument();
  });
});
