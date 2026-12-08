// The person's side of an Admin reading the words of their requests (#1389): the notices and record lines on My reporters, the tag on a request box, the top
// bar's button, and what is marked seen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MyReportersPage } from "./MyReporters";
import { TopBar } from "./components/TopBar";
import { onDay } from "./chatData";
import { RequestReadsProvider } from "./requestReads";
import { RespondError, type PeersApi, type RequestReadRecord, type RespondApi } from "./respondApi";
import type { PeersRead } from "./peers";
import type { MyPeers } from "./useMyPeers";
import type { RespondMe } from "./types";
import { RespondProvider } from "./useRespond";
import { FleetView } from "./FleetApp";
import { StreamTopBar } from "./components/StreamTopBar";
import { Console } from "./Console";
import { makeState } from "./fixtures";
import { stateFrom } from "./testState";

const T0 = new Date(2026, 10, 30, 14, 2).getTime();
const ED: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
const ROOT: RespondMe = { enabled: true, signedIn: true, name: "Admin", id: null, admin: true };
const HELD = "a held message in your Podium conversation between api-refactor and release-notes";

let n = 0;
function record(admin: string, over: Partial<RequestReadRecord> = {}): RequestReadRecord {
  const live = over.live ?? false;
  return { id: `rq-${++n}`, requestId: "m1", admin, startedAt: T0 - n * 60_000, lastSeenAt: T0, live, until: T0 + 30_000, unseen: true, what: "message", from: "api-refactor", to: "release-notes", level: null, sessions: ["s-api", "s-notes"], doing: `reading ${HELD}`, did: `read ${HELD}`, ...over };
}
const reason = (admin: string, over: Partial<RequestReadRecord> = {}) =>
  record(admin, { requestId: "a1", what: "reason", level: "send", sessions: null, doing: "reading why docs-writer asks to send to ci", did: "read why docs-writer asked to send to ci", ...over });

const end = (machine: string, name: string | null) => ({ machine, name });
const REQUESTS = [
  { id: "m1", kind: "message", at: T0, from: end("mac", "api-refactor"), to: end("desk", "release-notes"), fromKey: "k1", toKey: "k2", level: null, by: "api-refactor", reason: null, text: "Should I?", messageId: "x" },
  { id: "a1", kind: "access", at: T0, from: end("mac", "docs-writer"), to: end("ci", null), fromKey: "k1", toKey: "k3", level: "send", by: "docs-writer", reason: "To rebuild.", text: null, messageId: null },
] as PeersRead["requests"];

const peers = (requests: PeersRead["requests"] = REQUESTS): MyPeers => ({
  data: { enabled: true, owner: "Ed", requests, reporters: [{ key: "k1", machine: "mac", os: null, peers: true, state: "reporting", lastSeenAt: T0, reporterName: "podium-reporter", version: "1.0.0", compat: "ok", live: [], adminRespond: false }], rights: [], serverTime: T0, serverStartedAt: 0, defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} }, limits: { server: { roundTrips: 10, perMinute: 6, maxChars: 20000 }, effective: { roundTrips: 10, perMinute: 6, maxChars: 20000 } } } as unknown as PeersRead,
  loadError: null,
  skew: 0,
  reload: async () => {},
  change: async () => null,
});

function api(records: RequestReadRecord[], me: RespondMe = ED) {
  const state = { records };
  const requestReads = vi.fn(async () => ({ ok: true as const, serverTime: T0, records: structuredClone(state.records) }));
  const requestReadsSeen = vi.fn(async (ids: string[]) => ({ ok: true as const, seen: ids.length }));
  return { state, requestReads, requestReadsSeen, me: vi.fn(async () => me), signIn: vi.fn(), signOut: vi.fn() };
}

const flush = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });

function Shell({ fake, rev, page, peersOn }: { fake: ReturnType<typeof api>; rev: number; page: "reporters" | "bar" | "both"; peersOn: boolean }) {
  return (
    <RespondProvider flagsOn peersOn={peersOn} api={fake as unknown as RespondApi}>
      <RequestReadsProvider rev={rev}>
        {page !== "reporters" && <TopBar page="Fleet" phase="live" reporters={1} myReporters={{ count: peersOn ? 2 : null, current: false, off: !peersOn }} />}
        {page !== "bar" && <MyReportersPage me={ED} peersOn={peersOn} peers={peers()} api={{} as PeersApi} now={T0} />}
      </RequestReadsProvider>
    </RespondProvider>
  );
}

async function show(records: RequestReadRecord[], opts: { page?: "reporters" | "bar" | "both"; peersOn?: boolean; me?: RespondMe; fake?: ReturnType<typeof api> } = {}) {
  const fake = opts.fake ?? api(records, opts.me);
  const el = (rev: number) => <Shell fake={fake} rev={rev} page={opts.page ?? "reporters"} peersOn={opts.peersOn ?? true} />;
  const view = render(el(0));
  await flush();
  let rev = 0;
  const signal = async () => {
    view.rerender(el(++rev));
    await flush();
  };
  return { fake, signal, ...view };
}

const notices = () => screen.queryAllByTestId("request-read-notice");
const lines = () => screen.queryAllByTestId("request-read-record");
const link = () => screen.queryByRole("link", { name: /^My reporters/ });

beforeEach(() => {
  n = 0;
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("My reporters after an Admin's read (#1389)", () => {
  it("shows a red notice with no X while a read is live, above the page, and tags the request it is about", async () => {
    await show([record("Dana", { live: true })]);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toHaveTextContent(`Dana (an Admin) is reading ${HELD}. Only you and Admins can open it. The notice clears about 30 seconds after Dana stops.`);
    expect(within(notices()[0]!).queryByRole("button")).toBeNull();
    expect(within(screen.getByRole("group", { name: "A message waiting for approval" })).getByTestId("request-read-tag")).toHaveTextContent("Admin reading");
    expect(within(screen.getByRole("group", { name: "A request for access" })).queryByTestId("request-read-tag")).toBeNull();
    expect(screen.getByRole("region", { name: "A message waiting for approval: its words" })).toHaveTextContent("Should I?");
    expect(notices()[0]!.compareDocumentPosition(screen.getByRole("region", { name: "Waiting for you" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("names every Admin reading one thing in one notice, and keeps different things apart", async () => {
    await show([record("Alex", { live: true }), record("Dana", { live: true }), record("Dana", { live: true })]);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toHaveTextContent(`Dana and Alex (Admins) are reading ${HELD}.`);
    expect(notices()[0]).toHaveTextContent("after they stop.");
    cleanup();
    await show([reason("Alex", { live: true }), record("Dana", { live: true })]);
    expect(notices()).toHaveLength(2);
    expect(notices()[1]).toHaveTextContent("Alex (an Admin) is reading why docs-writer asks to send to ci.");
    cleanup();
    await show(["Alex", "Dana", "Sam"].map((a) => record(a, { live: true })));
    expect(notices()[0]).toHaveTextContent("Sam, Dana and 1 more Admin are reading");
    cleanup();
    await show(["Alex", "Dana", "Sam", "Root"].map((a) => record(a, { live: true })));
    expect(notices()[0]).toHaveTextContent("Root, Sam and 2 more Admins are reading");
  });

  it("leaves a line for each read, three before Show more, and marks seen only the lines it drew", async () => {
    const records = ["Dana", "Dana", "Alex", "Admin secret", "Alex"].map((a) => record(a));
    records[2] = reason("Alex");
    const { fake } = await show(records);
    expect(lines()).toHaveLength(3);
    expect(lines()[0]).toHaveTextContent(`Dana (an Admin) read ${HELD} on ${onDay(records[0]!.startedAt)}.`);
    expect(fake.requestReadsSeen.mock.calls).toEqual([[[records[0]!.id, records[1]!.id, records[2]!.id]]]);
    fireEvent.click(screen.getByRole("button", { name: "Show 2 more reads" }));
    await flush();
    expect(lines()).toHaveLength(5);
    expect(fake.requestReadsSeen.mock.calls[1]).toEqual([[records[3]!.id, records[4]!.id]]);
    expect(screen.queryByRole("button", { name: /more read/ })).toBeNull();
  });

  it("hides a line when its X is pressed, in this browser, and says one more read in the singular", async () => {
    const records = ["Dana", "Alex", "Root", "Sam"].map((a) => record(a, { unseen: false }));
    const { fake } = await show(records);
    expect(screen.getByRole("button", { name: "Show 1 more read" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: `Close notice: Dana (an Admin) read ${HELD} on ${onDay(records[0]!.startedAt)}.` }));
    expect(lines().map((l) => l.textContent!.split(" (")[0])).toEqual(["Alex", "Root", "Sam"]);
    cleanup();
    await show(records);
    expect(lines()).toHaveLength(3);
    expect(fake.requestReadsSeen).not.toHaveBeenCalled();
  });

  it("keeps the records above Orchestrator messaging is off", async () => {
    await show([record("Dana")], { peersOn: false });
    expect(lines()).toHaveLength(1);
    expect(screen.getByText("Orchestrator messaging is off")).toBeInTheDocument();
  });

  it("reads again when the signal moves and when a live read's time passes, and turns the notice into a line", async () => {
    const live = record("Dana", { live: true });
    const { fake, signal } = await show([live]);
    expect(fake.requestReads).toHaveBeenCalledTimes(1);
    // The ping extended it: asked again once its end has passed, and still live.
    await act(async () => void (await vi.advanceTimersByTimeAsync(31_500)));
    expect(fake.requestReads).toHaveBeenCalledTimes(2);
    expect(notices()).toHaveLength(1);
    fake.state.records = [{ ...live, live: false }];
    await act(async () => void (await vi.advanceTimersByTimeAsync(31_500)));
    await flush();
    expect(notices()).toHaveLength(0);
    expect(lines()).toHaveLength(1);
    fake.state.records = [record("Alex"), { ...live, live: false }];
    await signal();
    expect(lines()).toHaveLength(2);
  });

  it("tries a failed read again, keeps what it had, and drops it when the sign-in has gone", async () => {
    const fake = api([record("Dana", { live: true })]);
    const { signal } = await show([], { fake });
    fake.requestReads.mockRejectedValueOnce(new Error("offline"));
    await signal();
    expect(notices()).toHaveLength(1);
    const before = fake.requestReads.mock.calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
    expect(fake.requestReads.mock.calls.length).toBe(before + 1);
    fake.requestReads.mockRejectedValueOnce(new RespondError(401, {}));
    await signal();
    expect(notices()).toHaveLength(0);
  });

  it("asks nothing while the page is hidden, and asks again at once when it is shown", async () => {
    const hidden = (on: boolean) => {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue(on ? "hidden" : "visible");
      document.dispatchEvent(new Event("visibilitychange"));
    };
    const fake = api([record("Dana", { live: true })]);
    const { signal } = await show([], { fake });
    fake.requestReads.mockRejectedValueOnce(new Error("offline"));
    await signal();
    hidden(true);
    await flush();
    const before = fake.requestReads.mock.calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(fake.requestReads.mock.calls.length).toBe(before);
    hidden(false);
    await flush();
    expect(fake.requestReads.mock.calls.length).toBe(before + 1);
    vi.restoreAllMocks();
  });

  it("says a line again to the server when saying it was seen failed", async () => {
    const fake = api([record("Dana")]);
    fake.requestReadsSeen.mockRejectedValueOnce(new Error("offline"));
    await show([], { fake, page: "reporters" });
    expect(fake.requestReadsSeen).toHaveBeenCalledTimes(1);
    cleanup();
    await show([], { fake });
    expect(fake.requestReadsSeen).toHaveBeenCalledTimes(2);
  });

  it("asks nothing for the admin secret", async () => {
    const { fake } = await show([record("Dana")], { me: ROOT });
    expect(fake.requestReads).not.toHaveBeenCalled();
    expect(lines()).toHaveLength(0);
  });
});

describe("the top bar's My reporters button after an Admin's read (#1389)", () => {
  it("is tagged Admin reading while a read is live", async () => {
    await show([record("Dana", { live: true }), record("Alex")], { page: "bar" });
    expect(link()).toHaveTextContent("My reporters · 2 waitingAdmin reading");
    expect(link()).toHaveClass("ar-marked");
  });

  it("counts the reads not seen yet, and drops the count once their lines have been drawn", async () => {
    await show([record("Dana"), record("Alex"), record("Sam", { unseen: false })], { page: "bar" });
    expect(link()).toHaveTextContent("My reporters · 2 waiting · 2 Admin reads");
    cleanup();
    await show([record("Dana")], { page: "both" });
    expect(link()).toHaveTextContent(/^My reporters · 2 waiting$/);
  });

  it("shows to a signed-in person with messaging off, with no count of waiting requests, so a cut-off reporter can be found (#684)", async () => {
    await show([record("Dana")], { page: "bar", peersOn: false });
    expect(link()).toHaveTextContent(/^My reporters · 1 Admin read$/);
    cleanup();
    await show([record("Dana", { live: true })], { page: "bar", peersOn: false });
    expect(link()).toHaveTextContent("My reportersAdmin reading");
    cleanup();
    await show([record("Dana", { unseen: false })], { page: "bar", peersOn: false });
    expect(link()).toHaveTextContent(/^My reporters$/);
    expect(link()).toHaveAttribute("href", "#/me/reporters");
  });
});

describe("sign-in for the records with every feature off (#1389)", () => {
  const OUT: RespondMe = { enabled: true, signedIn: false, name: null, id: null, admin: false };
  const NONE: RespondMe = { enabled: false, signedIn: false, name: null, id: null, admin: false };
  const quiet = { onerror: null, readyState: 1, addEventListener() {}, close() {} };
  const allOff = { open: () => quiet, fetchState: async () => makeState() };
  const pages = {
    "the wall": (fake: RespondApi) => <FleetView state={stateFrom()} respondApi={fake} />,
    "a page with the shared top bar": (fake: RespondApi) => (
      <Console fleetOptions={allOff} respondApi={fake}>
        <StreamTopBar page="History" />
      </Console>
    ),
  };

  it.each(Object.entries(pages))("asks the server on %s, and offers Sign in only when the server does", async (_where, draw) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
    const offered = api([], OUT);
    render(draw(offered as unknown as RespondApi));
    await flush();
    expect(offered.me).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Use your username and token to sign into Podium. If you do not have a username or token, reach out to your Administrator.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent(/To see your reporters|Signing in shows|respond/);
    cleanup();
    const refused = api([], NONE);
    render(draw(refused as unknown as RespondApi));
    await flush();
    expect(refused.me).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    vi.unstubAllGlobals();
  });
});
