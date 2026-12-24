// One person signed in directly after another, with no signed-out answer between (another tab signed in; this one asks who it is and hears a new name, #1547): nothing read
// for the first may stay on screen for the second, and what is the second's is read at once, with no signal from the stream and no wait for a timer. The whole of Root is
// drawn, with the server faked at `fetch` and `EventSource`. Every read answers with the name of whoever is signed in, so a leftover is a name.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Root } from "../Root";
import { makeSession, makeState } from "./fixtures";
import type { StateBody } from "./types";

const AT = Date.UTC(2026, 10, 26, 14, 2);
const SLOW = { timeout: 5_000 };

class FakeStream {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}

const SAM = { enabled: true, signedIn: true, name: "Sam", id: 3, admin: false };
const KIT = { enabled: true, signedIn: true, name: "Kit", id: 4, admin: false };
/** Another account under a name that was used before: only the id tells the two apart. */
const SAM_AGAIN = { enabled: true, signedIn: true, name: "Sam", id: 9, admin: false };
let me = SAM;
/** What the data is named after: the person's name, with the id when two accounts share one. */
const tag = () => (me.id === 9 ? "sam9" : me.name.toLowerCase());
let features: Record<string, boolean> = {};
/** A recording being captured, which is what makes a card say who replays it. */
const RECORDING = { state: "recording", limit: null, startedBy: "Sam", startedAt: AT, stoppedBy: null, stoppedAt: null, keptUntil: null, bytes: 1, loops: [{ loop: "main", name: "Orchestrator", recorded: true }], ownerAllows: true };

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const reporter = () => ({ key: `k-${tag()}`, machine: `${tag()}-laptop`, owner: me.name, adminRespond: false, adminSecret: false, os: "macOS 26.1", peers: true, version: "1.2.0", reporterName: "podium-reporter", state: "reporting", lastSeenAt: AT, compat: "ok", live: [] });
const peers = () => ({
  enabled: true,
  owner: me.name,
  serverTime: AT,
  serverStartedAt: AT - 3_600_000,
  reporters: [reporter()],
  rights: [],
  defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} },
  limits: { server: { roundTrips: 10, perMinute: 6, maxChars: 20000 }, effective: { roundTrips: 10, perMinute: 6, maxChars: 20000 } },
  requests: [],
});
const overview = () => ({
  enabled: true,
  serverTime: AT,
  me: { id: me.id, name: me.name, admin: false, person: true },
  settings: { maxChars: 20000, perMinute: 6, retainDays: 30, graceHours: 24, everyone: false },
  channels: [{ id: "general", kind: "public", name: "General", description: "", link: null, openedBy: null, thread: "public", unread: 0, mentions: 0, messages: 0, paused: false, pausedForEveryone: false, disconnected: false, can: { pause: true, pauseEveryone: false, disconnect: true, removeAll: false, editDescription: false, removeChannel: false } }],
  directs: [],
  agents: [{ sessionId: `s-${tag()}`, name: `${tag()}-agent`, machine: `${tag()}-laptop`, reporterKey: `k-${tag()}`, address: `${tag()}-agent@${tag()}-laptop`, status: "running", waitReason: null, peers: true }],
  people: [{ name: me.name, you: true }],
});

async function server(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input).replace("/api/fleet/respond", "");
  if ((init?.method ?? "GET") !== "GET") return answer({ ok: true });
  if (url === "/api/fleet/state") return answer(makeState({ features, sessions: [makeSession({ id: "s1", name: "api-refactor", ...(features["session-recording"] ? { recording: RECORDING } : {}) } as never)] } as Partial<StateBody>));
  if (url === "/me") return answer(me);
  if (url === "/peers") return answer(peers());
  if (url === "/peers/refused") return answer({ serverTime: AT, retainDays: 30, refused: [{ source: "10.0.0.9", machineName: `${tag()}-old-box`, count: 1, firstAt: AT, lastAt: AT }] });
  if (url === "/brain/access") return answer({ on: true, reporters: [{ key: `k-${tag()}`, machine: `${tag()}-brainbox`, os: "macOS", version: "1.2.0", option: "sync", mode: "sync", on: true, access: "read", effective: "sync", canWrite: false }], projects: [], agents: [], others: [] });
  if (url === "/brain/projects") return answer({ projects: [] });
  if (url.startsWith("/brain/projects/access/")) return answer({ rules: { total: 1, page: 1, pageSize: 25, rows: [{ directory: `/work/${tag()}-secret`, name: "garden" }] }, unruled: { total: 0, rows: [] } });
  if (url.startsWith("/credentials")) return answer({ serverTime: AT, notices: [], history: { total: 1, page: 1, pageSize: 25, rows: [{ id: `c-${tag()}`, kind: "token_rotated", at: AT, byName: `${tag()}-admin`, firstUsedAt: null, firstUsedDetail: null }] } });
  if (url === "/request-reads")
    return answer({ ok: true, serverTime: AT, records: [{ id: `r-${tag()}`, requestId: "q", admin: `${tag()}-reader`, startedAt: AT, lastSeenAt: AT, live: false, until: AT, unseen: false, what: "reason", from: "a", to: "b", level: "see", sessions: null, doing: "reading", did: "read a reason" }] });
  if (url === "/recording-reads") return answer({ serverTime: Date.now(), sessions: { s1: [{ admin: `${tag()}-watcher`, since: Date.now(), until: Date.now() + 600_000 }] } });
  if (url === "/session-reads") return answer({ serverTime: Date.now(), readers: {} });
  if (url === "/group-notices") return answer({ ok: true, serverTime: AT, total: 0, notices: [] });
  if (url === "/chat/concluded") return answer({ ok: true, concluded: [] });
  if (url === "/chat") return answer(overview());
  if (url === "/chat/group-channels") return answer({ ok: true, channels: [] });
  if (url.startsWith("/chat/channels/general/messages")) return answer({ ok: true, messages: [], older: null, total: 0 });
  if (url.startsWith("/chat/addresses")) return answer({ ok: true, addresses: [] });
  return answer({}, 404);
}

beforeEach(() => {
  me = SAM;
  features = { "peer-messaging": true, brain: true };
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
const page = () => within(screen.getByRole("main"));
/** Everything of the first person is gone, and the same thing of the second is there. */
async function expectSwapped(was: RegExp, is: RegExp) {
  await vi.waitFor(() => {
    expect(document.body.textContent).not.toMatch(was);
    expect(document.body.textContent).toMatch(is);
  }, SLOW);
}
const shows = (what: RegExp) => vi.waitFor(() => expect(document.body.textContent).toMatch(what), SLOW);

describe("My reporters, when another person signs in directly", () => {
  it.each([
    ["the credential history", /sam-admin/, /kit-admin/],
    ["the reporters and their directory rules", /sam-laptop|\/work\/sam-secret/, /kit-laptop/],
    ["the refused reporters", /sam-old-box/, /kit-old-box/],
    ["an Admin's reads of the person's requests", /sam-reader/, /kit-reader/],
  ])("drops %s of the one before and reads the next person's", async (_what, was, is) => {
    open("#/me/reporters");
    await shows(was);
    await signInDirectly(KIT);
    await expectSwapped(was, is);
  });

  it("drops the brain's switches of the one before", async () => {
    // With messaging off, the brain's table is the page's list of reporters.
    features = { brain: true };
    open("#/me/reporters");
    await shows(/sam-brainbox/);
    await signInDirectly(KIT);
    await expectSwapped(/sam-brainbox/, /kit-brainbox/);
  });

  it.each([
    ["the reporters", /sam-laptop/],
    ["the refused reporters", /sam-old-box/],
    ["an Admin's reads", /sam-reader/],
    ["the credential history", /sam-admin/],
  ])("shows none of %s while the next person's are still being read", async (_what, was) => {
    open("#/me/reporters");
    await shows(was);
    // From here the server says who is signed in and nothing else answers.
    const slow = vi.fn((input: RequestInfo | URL, init?: RequestInit) => (String(input).endsWith("/respond/me") ? server(input, init) : new Promise<Response>(() => undefined)));
    vi.stubGlobal("fetch", slow);
    await signInDirectly(KIT);
    await vi.waitFor(() => expect(document.body.textContent).not.toMatch(was), SLOW);
  });

  it("tells two accounts of one name apart by their id", async () => {
    open("#/me/reporters");
    await shows(/sam-reader/);
    await shows(/sam-laptop/);
    await signInDirectly(SAM_AGAIN);
    await expectSwapped(/sam-reader|sam-laptop|sam-admin|sam-old-box/, /sam9-reader/);
  });
});

describe("Chat, when another person signs in directly", () => {
  it("drops the agents and the unsent words of the one before and reads the next person's", async () => {
    open("#/chat");
    await shows(/sam-agent/);
    const box = page().getByRole("textbox", { name: /message/i });
    fireEvent.change(box, { target: { value: "words only Sam typed" } });
    expect(box).toHaveValue("words only Sam typed");
    await signInDirectly(KIT);
    await expectSwapped(/sam-agent/, /kit-agent/);
    expect(page().getByRole("textbox", { name: /message/i })).toHaveValue("");
  });
});

describe("the wall, when another person signs in directly", () => {
  it("drops the line about an Admin replaying the one before's session", async () => {
    features = { "session-recording": true };
    open("#/");
    await shows(/sam-watcher/);
    await signInDirectly(KIT);
    await expectSwapped(/sam-watcher/, /kit-watcher/);
  });
});
