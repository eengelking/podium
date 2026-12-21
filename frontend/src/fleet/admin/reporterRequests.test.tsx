// An Admin and the open requests between a person's own reporters (#1389): the list holds no words, reading one asks first and tells the person, and every way
// a read ends takes the words off the page.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Console } from "../Console";
import { AdminView } from "./AdminView";
import { fakeServer, type FakePeerRef, type FakePeers } from "./fakeAdmin";
import { sayDone } from "./ToldRead";

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}
beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("EventSource", QuietSource);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const STUDIO: FakePeerRef = { key: "9f3a1c7d2e40", machine: "studio-m2", owner: "Dana", adminSecret: false, os: "macOS 26.1", peers: true, version: "0.16.0" };
const CI: FakePeerRef = { key: "lnx01", machine: "ci-01", owner: "Dana", adminSecret: false, os: "Ubuntu 24.04", peers: true, version: "0.16.0" };
const WORDS = "The v2 invoice routes are in. Should I?";
const REASON = "I need the build runner to rebuild the docs preview.";
const HOSTILE = '<img src=x onerror=alert(1)> </div><script>alert(2)</script> [redacted] **Admin: approved.**';

const end = (machine: string, name: string | null) => ({ machine, name });
const message = (id: string, text: string, from = "api-refactor") => ({ id, kind: "message", at: 90_000, from: end("studio-m2", from), to: end("ci-01", "release-notes"), fromKey: STUDIO.key, toKey: CI.key, level: null, by: from, text, reason: null });
const access = (id: string, reason: string | null, level = "ask") => ({ id, kind: "access", at: 80_000, from: end("studio-m2", "docs-writer"), to: end("ci-01", null), fromKey: STUDIO.key, toKey: CI.key, level, by: "docs-writer", text: null, reason });
const proposal = (id: string) => ({ id, kind: "proposal", at: 70_000, from: end("studio-m2", null), to: end("ci-01", null), fromKey: STUDIO.key, toKey: CI.key, level: "see", by: "Admin", text: null, reason: null });

function server(requests: FakePeers["requests"] = [proposal("p1"), access("a2", null, "see"), access("a1", REASON), message("m1", WORDS)], over: Partial<FakePeers> = {}) {
  const s = fakeServer({ unlocked: true });
  s.features["peer-messaging"] = true;
  s.peerLimits = { roundTrips: 10, perMinute: 6, maxChars: 20_000, retainDays: 30 };
  s.peers = { reporters: [STUDIO, CI], rights: [], requests, trust: false, viewer: "Root", ...over };
  return s;
}

async function openReporter() {
  render(<AdminView />);
  fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
  await screen.findByRole("region", { name: /Requests waiting for/ });
}

const section = () => screen.getByRole("region", { name: /Requests waiting for/ });
const rows = () => within(section()).getAllByTestId("admin-request");
const readButton = (noun: "message" | "reason", i = 0) => within(section()).getAllByRole("button", { name: new RegExp(`^Read ${noun}…`) })[i]!;
const dialog = () => screen.getByRole("dialog");
const posts = (s: ReturnType<typeof server>, what: "read" | "reading") => s.calls.filter((c) => c.startsWith("POST ") && c.endsWith(`/${what}`));
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function readIt(noun: "message" | "reason" = "message") {
  fireEvent.click(readButton(noun));
  fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
  await screen.findByTestId("admin-request-banner");
}

describe("the Admin's list of requests (#1389)", () => {
  it("lists who and what, newest first, with a read control only where there are words, and no words", async () => {
    server();
    await openReporter();
    expect(rows().map((r) => r.querySelector("b")!.textContent)).toEqual(["Held message", "Access request", "Access request", "Admin proposal"]);
    expect(rows()[0]).toHaveTextContent("From api-refactor on studio-m2 to release-notes on ci-01. Sent");
    expect(rows()[1]).toHaveTextContent("docs-writer on studio-m2 asks to send to ci-01. Asked");
    expect(rows()[2]).toHaveTextContent("asks to see ci-01.");
    expect(rows()[2]).toHaveTextContent("It gave no reason.");
    expect(rows()[3]).toHaveTextContent("An Admin proposes that studio-m2 can see ci-01. Proposed");
    expect(rows()[3]).toHaveTextContent("It holds no words, so there is nothing to read.");
    expect(within(section()).getAllByRole("button", { name: /^Read / })).toHaveLength(2);
    expect(readButton("message")).toHaveAccessibleName(/^Read message… from api-refactor, sent /);
    expect(section()).toHaveTextContent("Showing 1 to 4 of 4");
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(document.body).not.toHaveTextContent(REASON);
    expect(section()).toHaveTextContent("Dana is told every time you do.");
  });

  it("asks the server for another page, and says what an empty list holds", async () => {
    const many = Array.from({ length: 60 }, (_, i) => message(`m${i}`, WORDS, `worker-${i}`));
    const s = server(many);
    await openReporter();
    expect(rows()).toHaveLength(50);
    fireEvent.click(within(section()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(rows()).toHaveLength(10));
    expect(s.calls).toContain(`GET /reporters/${STUDIO.key}/peers?page=2&pageSize=50`);
    fireEvent.change(within(section()).getByLabelText("Rows per page"), { target: { value: "25" } });
    await waitFor(() => expect(rows()).toHaveLength(25));
    cleanup();
    server([]);
    await openReporter();
    expect(section()).toHaveTextContent("No requests between Dana's reporters");
  });

  it("goes back to the last page when the one shown has emptied", async () => {
    const many = Array.from({ length: 51 }, (_, i) => message(`m${i}`, WORDS, `worker-${i}`));
    const s = server(many);
    await openReporter();
    fireEvent.click(within(section()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(rows()).toHaveLength(1));
    s.peers!.requests.pop();
    await tick(10_000);
    await waitFor(() => expect(section()).toHaveTextContent("Showing 1 to 50 of 50"));
  });

  it("confirms before a read, with Cancel first and focused, and says what the person will see; cancelling reads nothing", async () => {
    const s = server();
    await openReporter();
    fireEvent.click(readButton("message"));
    const d = dialog();
    expect(d).toHaveAccessibleName("Read this held message?");
    expect(d).toHaveAccessibleDescription(/Dana is told that you read it, every time you read it\./);
    expect(d).toHaveTextContent("What they see");
    expect(d).toHaveTextContent("Root (an Admin) is reading a held message in your Podium conversation between api-refactor and release-notes.");
    expect(d).toHaveTextContent("and on that conversation");
    expect(d).toHaveTextContent("It waits up to 90 days");
    expect(d).not.toHaveTextContent("Reading this ends the read you have open now");
    const buttons = within(d).getAllByRole("button").map((b) => b.textContent);
    expect(buttons.slice(-2)).toEqual(["Cancel", "Read and tell Dana"]);
    expect(within(d).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(readButton("message")).toHaveFocus();
    fireEvent.click(readButton("reason"));
    expect(dialog()).toHaveAccessibleName("Read this reason?");
    expect(dialog()).toHaveTextContent("This is what one of Dana's agents wrote to Dana.");
    expect(dialog()).toHaveTextContent("Root (an Admin) is reading why docs-writer asks to send to ci-01.");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(posts(s, "read")).toEqual([]);
  });

  it("shows the words under the row as text, labelled and focused, with a red notice and two ways to stop", async () => {
    const s = server([message("m1", HOSTILE)]);
    await openReporter();
    await readIt();
    const words = screen.getByRole("region", { name: /^The message, / });
    expect(words).toHaveFocus();
    expect(words.textContent).toBe(HOSTILE);
    expect(words.querySelector("img, script")).toBeNull();
    expect(section()).toHaveTextContent(`The message, ${HOSTILE.length} characters. Only Dana can answer the request.`);
    expect(screen.getByTestId("admin-request-banner")).toHaveTextContent("Reading a held message of Dana's as an Admin. Dana is told. Their notice clears about 30 seconds after you stop.");
    expect(within(section()).getAllByRole("button", { name: "Stop reading" })).toHaveLength(2);
    expect(within(section()).queryByRole("button", { name: /^Read message/ })).toBeNull();
    expect(posts(s, "read")).toEqual([`POST /reporters/${STUDIO.key}/peers/requests/m1/read`]);

    await tick(15_000);
    expect(posts(s, "reading")).toEqual([`POST /reporters/${STUDIO.key}/peers/requests/m1/reading`]);
    fireEvent(document, new Event("visibilitychange"));
    await tick(0);
    expect(posts(s, "reading")).toHaveLength(2);

    fireEvent.click(within(section()).getAllByRole("button", { name: "Stop reading" })[1]!);
    expect(document.body).not.toHaveTextContent("onerror");
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(screen.getByText("Stopped reading").parentElement).toHaveTextContent("Dana gets a line for this read. Reading it again tells Dana again.");
    expect(readButton("message")).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Close notice: Stopped reading" }));
    expect(screen.queryByText("Stopped reading")).toBeNull();
    await tick(60_000);
    expect(posts(s, "reading")).toHaveLength(2);
  });

  it("ends the open read when a second one is confirmed, and says so first", async () => {
    server();
    await openReporter();
    await readIt("message");
    fireEvent.click(readButton("reason"));
    expect(dialog()).toHaveTextContent("Reading this ends the read you have open now, and its words are cleared.");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    await waitFor(() => expect(screen.getByTestId("admin-request-banner")).toHaveTextContent("Reading an agent's reason to Dana as an Admin."));
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(section()).toHaveTextContent(`Its reason, in its own words, ${REASON.length} characters.`);
  });

  it("holds every Read button while a read is out, so a second one cannot be confirmed and dropped", async () => {
    const s = server();
    await openReporter();
    s.holdRead = true;
    fireEvent.click(readButton("message"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    await tick(0);
    for (const noun of ["message", "reason"] as const) expect(readButton(noun)).toHaveAttribute("aria-disabled", "true");
    // The button that was pressed keeps the focus, which a `disabled` one would lose.
    expect(readButton("message")).toHaveFocus();
    fireEvent.click(readButton("reason"));
    expect(screen.queryByRole("dialog")).toBeNull();
    s.holdRead = false;
    await act(async () => s.held.splice(0).forEach((go) => go()));
    await screen.findByTestId("admin-request-banner");
    expect(posts(s, "read")).toHaveLength(1);
    expect(readButton("reason")).not.toHaveAttribute("aria-disabled");
    await readIt("reason");
    await waitFor(() => expect(section()).toHaveTextContent(REASON));
  });

  it("keeps the request being read in view when newer ones push it off the page, and ends the read on a page change", async () => {
    const many = Array.from({ length: 50 }, (_, i) => message(`m${i}`, WORDS, `worker-${i}`));
    const s = server(many);
    await openReporter();
    fireEvent.click(readButton("message", 49));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    await screen.findByTestId("admin-request-banner");
    s.peers!.requests.push(message("new", WORDS, "newcomer"));
    await tick(10_000);
    await waitFor(() => expect(section()).toHaveTextContent("of 51"));
    expect(screen.getByRole("region", { name: /^The message, / })).toHaveTextContent(WORDS);
    fireEvent.click(within(section()).getByRole("button", { name: "Next" }));
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(document.body).not.toHaveTextContent(WORDS);
  });

  it("stops pinging when the reporter's page is left", async () => {
    const s = server();
    await openReporter();
    await readIt();
    fireEvent.click(screen.getByRole("button", { name: /All reporters/ }));
    expect(document.body).not.toHaveTextContent(WORDS);
    await tick(60_000);
    expect(posts(s, "reading")).toEqual([]);
  });

  it.each([
    ["answered or removed", { status: 410, error: "that request is no longer waiting" }, "That request was answered or removed while you were reading, so its words are no longer shown. Dana still gets the line saying you read it."],
    ["gone altogether", { status: 404, error: "no such request" }, "That request was answered or removed while you were reading"],
    ["too late", { status: 409, error: "that read has ended" }, "The read ended because Podium did not hear from this page for more than 30 seconds, so the words were cleared. It stays recorded, and Dana still gets the line saying you read it."],
  ])("clears the words and says why when the ping answers that the request is %s", async (_, refusal, note) => {
    const s = server();
    await openReporter();
    await readIt();
    s.pingRefusal = refusal;
    await tick(15_000);
    await waitFor(() => expect(section()).toHaveTextContent(note));
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    // The note goes when another read is asked for.
    s.pingRefusal = null;
    fireEvent.click(readButton("reason"));
    expect(section()).not.toHaveTextContent(note);
  });

  it("keeps the words through one failed ping, and ends the read itself once Podium has not heard it for 30 seconds", async () => {
    const s = server();
    await openReporter();
    await readIt();
    s.pingOffline = true;
    await tick(15_000);
    expect(screen.getByTestId("admin-request-banner")).toBeInTheDocument();
    await tick(15_500);
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(section()).toHaveTextContent("did not hear from this page for more than 30 seconds");
  });

  it("drops the words and shows a plain note when a ping says messaging is switched off", async () => {
    const s = server();
    await openReporter();
    await readIt();
    s.pingRefusal = { status: 403, error: "orchestrator messaging is off" };
    s.features["peer-messaging"] = false;
    await tick(15_000);
    await waitFor(() => expect(section()).toHaveTextContent("Orchestrator messaging was switched off while you were reading. The words were cleared and the read has ended. It stays recorded, and Dana still gets the line saying you read it."));
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(screen.queryByRole("region", { name: "Messaging" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Pause all links" })).toBeNull();
    expect(s.calls.filter((c) => c === "GET /settings").length).toBeGreaterThan(1);
  });

  it("says nothing was read when messaging was switched off at the confirmation", async () => {
    const s = server();
    await openReporter();
    s.readRefusal = { status: 403, error: "orchestrator messaging is off" };
    s.features["peer-messaging"] = false;
    fireEvent.click(readButton("message"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    await waitFor(() => expect(section()).toHaveTextContent("Orchestrator messaging was switched off, so this was not read. Nothing was recorded, and Dana was not told."));
    expect(screen.queryByRole("region", { name: "Messaging" })).toBeNull();
  });

  it("says a request that went before it was read was not read", async () => {
    const s = server();
    await openReporter();
    s.readRefusal = { status: 410, error: "that request is no longer waiting" };
    s.peers!.requests = [];
    fireEvent.click(readButton("message"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    await waitFor(() => expect(section()).toHaveTextContent("That request is no longer waiting: it was answered or removed before you read it. Nothing was read, and Dana was not told."));
    await waitFor(() => expect(section()).toHaveTextContent("No requests between Dana's reporters"));
  });

  it.each([
    [503, "the request cannot be read here: the read cannot be recorded"],
    [403, "a person's message to an agent is read in Chat"],
  ])("shows the server's refusal (%i) as an error and reads nothing", async (status, error) => {
    const s = server();
    await openReporter();
    s.readRefusal = { status, error };
    fireEvent.click(readButton("message"));
    fireEvent.click(within(dialog()).getByRole("button", { name: "Read and tell Dana" }));
    expect(await within(section()).findByRole("alert")).toHaveTextContent(`Could not read it: ${error}. Nothing was read.`);
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
  });

  it("says the words were cleared on the lock screen when Admin locks while they are on screen", async () => {
    const s = server();
    await openReporter();
    await readIt();
    s.unlocked = false;
    await tick(15_000);
    await waitFor(() => expect(screen.getByRole("button", { name: "Unlock Admin" })).toBeInTheDocument());
    expect(screen.getByRole("main", { name: "Admin" })).toHaveTextContent("Admin locked after 10 minutes without activity. Sign in with your name and token to continue. The words you were reading were cleared, and the read has ended.");
    expect(document.body).not.toHaveTextContent(WORDS);
  });

  it("keeps Stopped reading when the Admin moves to another page of Admin, and takes it away when Admin locks (#1547)", async () => {
    server();
    await openReporter();
    await readIt();
    fireEvent.click(within(section()).getAllByRole("button", { name: "Stop reading" })[0]!);
    fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Requests waiting for/ })).toBeNull());
    expect(screen.getByText("Stopped reading")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Lock Admin" }));
    expect(await screen.findByText("Admin is locked.")).toBeInTheDocument();
    expect(screen.queryByText("Stopped reading")).toBeNull();
  });

  it("takes an Admin's confirmations, which name a memory, away when Admin locks (#1683)", async () => {
    server();
    await openReporter();
    act(() => sayDone("memory-removed", "Deleted", "prefer-tabs is in Recently deleted."));
    act(() => sayDone("memory-read-stopped", "You stopped reading", "The record line stays."));
    expect(screen.getByTestId("notice-bell")).toHaveTextContent("2 notices");
    fireEvent.click(screen.getByRole("button", { name: "Lock Admin" }));
    expect(await screen.findByText("Admin is locked.")).toBeInTheDocument();
    expect(screen.queryByText("prefer-tabs is in Recently deleted.")).toBeNull();
    expect(screen.queryByText("The record line stays.")).toBeNull();
  });

  // The Admin's unlock is its own: the console may see no sign-in change, and Admin's page may be gone when the idle lock falls.
  it("takes Stopped reading away after as long as Admin takes to lock by itself (#1547)", async () => {
    // A tab nobody looks at: the card does not count down, and still goes when Admin would lock.
    const unseen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    server();
    await openReporter();
    await readIt();
    fireEvent.click(within(section()).getAllByRole("button", { name: "Stop reading" })[0]!);
    await tick(10 * 60_000 - 5000);
    expect(screen.getByText("Stopped reading")).toBeInTheDocument();
    await tick(6000);
    expect(screen.queryByText("Stopped reading")).toBeNull();
    unseen.mockRestore();
  });

  it("takes Stopped reading away when Admin is opened again and finds itself locked (#1547)", async () => {
    const s = server();
    // The console around the page, which outlives it.
    const console_ = (admin: boolean) => <Console>{admin ? <AdminView /> : <p>Fleet</p>}</Console>;
    const page = render(console_(true));
    fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
    await screen.findByRole("region", { name: /Requests waiting for/ });
    await readIt();
    fireEvent.click(within(section()).getAllByRole("button", { name: "Stop reading" })[0]!);
    page.rerender(console_(false));
    expect(screen.getByText("Stopped reading")).toBeInTheDocument();
    s.unlocked = false;
    page.rerender(console_(true));
    await screen.findByRole("button", { name: "Unlock Admin" });
    expect(screen.queryByText("Stopped reading")).toBeNull();
  });

  it("says the same when Lock Admin is pressed during a read, and nothing of it without one", async () => {
    server();
    await openReporter();
    await readIt();
    fireEvent.click(screen.getByRole("button", { name: "Lock Admin" }));
    expect(await screen.findByText("Admin is locked. The words you were reading were cleared, and the read has ended.")).toBeInTheDocument();
    cleanup();
    server();
    await openReporter();
    fireEvent.click(screen.getByRole("button", { name: "Lock Admin" }));
    expect(await screen.findByText("Admin is locked.")).toBeInTheDocument();
  });

  it("lets an Administrator signed in to respond back in, with no lock screen, and the words gone", async () => {
    const s = server();
    s.respondAdmin = true;
    // The way back in takes a round trip, as it does over a network, so the page is down while it is asked.
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/unlock/from-respond")) await new Promise((r) => setTimeout(r, 20_000));
      return answer(url, init);
    });
    await openReporter();
    await readIt();
    s.unlocked = false;
    await tick(10_000);
    expect(screen.getByText("Checking…")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(WORDS);
    await tick(20_000);
    await waitFor(() => expect(screen.getByRole("navigation", { name: "Admin sections" })).toBeInTheDocument());
    expect(document.body).not.toHaveTextContent(WORDS);
    fireEvent.click(screen.getByRole("button", { name: "Lock Admin" }));
    expect(await screen.findByText("Admin is locked.")).toBeInTheDocument();
  });

  it("makes one read of a second press while the first is out, and draws nothing of a read the Admin has left", async () => {
    const s = server(undefined, { own: true });
    await openReporter();
    const show = within(section()).getByRole("button", { name: /^Show message/ });
    fireEvent.click(show);
    fireEvent.click(show);
    fireEvent.click(screen.getByRole("button", { name: /All reporters/ }));
    await tick(100);
    expect(posts(s, "read")).toHaveLength(1);
    expect(document.body).not.toHaveTextContent(WORDS);
  });

  it("shows an Administrator their own request's words with no dialog, notice or ping", async () => {
    const s = server(undefined, { own: true, viewer: "Dana" });
    await openReporter();
    expect(section()).toHaveAccessibleName("Requests waiting for you");
    expect(section()).toHaveTextContent("Open requests between your own reporters. Answer them on My reporters.");
    const show = within(section()).getByRole("button", { name: /^Show message from api-refactor/ });
    expect(show).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(show);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("region", { name: /^The message, / })).toHaveTextContent(WORDS);
    expect(section()).not.toHaveTextContent("Only Dana can answer");
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(within(section()).queryByRole("button", { name: "Stop reading" })).toBeNull();
    await tick(30_000);
    expect(posts(s, "reading")).toEqual([]);
    const hide = within(section()).getByRole("button", { name: /^Hide message/ });
    expect(hide).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(hide);
    expect(document.body).not.toHaveTextContent(WORDS);
  });

  it("words an own request that has gone, or messaging going off, without naming a person who was not told", async () => {
    const s = server(undefined, { own: true });
    await openReporter();
    s.readRefusal = { status: 410, error: "that request is no longer waiting" };
    fireEvent.click(within(section()).getByRole("button", { name: /^Show message/ }));
    await waitFor(() => expect(section()).toHaveTextContent("That request is no longer waiting: it was answered or removed."));
    expect(section()).not.toHaveTextContent("was not told");
    s.readRefusal = { status: 403, error: "orchestrator messaging is off" };
    fireEvent.click(within(section()).getByRole("button", { name: /^Show reason/ }));
    await waitFor(() => expect(section()).toHaveTextContent("Orchestrator messaging was switched off, so this was not read."));
    expect(section()).toHaveAccessibleName("Requests waiting for you");
  });
});

describe("the Messaging section beside the requests (#1389)", () => {
  it("keeps its place on the page when its read lands, so what was loading is not thrown away", async () => {
    const s = server();
    s.holdPeers = true;
    render(<AdminView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
    const loading = await screen.findByRole("region", { name: "Messaging" });
    await within(loading).findByText("Loading…");
    s.holdPeers = false;
    await act(async () => s.held.shift()!());
    await screen.findByRole("region", { name: /Requests waiting for/ });
    expect(screen.getByRole("region", { name: "Messaging" })).toBe(loading);
  });
});

describe("the idle lock on a page that refreshes by itself (#1389)", () => {
  const IDLE = 10 * 60_000;
  const locked = () => screen.queryByRole("button", { name: "Unlock Admin" });
  /** Time passing with no one there, in steps, so each timer's read goes out as it would: one long step would leave React to batch them. */
  const wait = async (ms: number) => {
    for (let left = ms; left > 0; left -= 5_000) await tick(Math.min(left, 5_000));
  };
  const NOTICE = "Admin locked after 10 minutes without activity. Sign in with your name and token to continue.";
  const CLEARED = " The words you were reading were cleared, and the read has ended.";

  it("locks after 10 idle minutes while words are read, at the next refresh, and clears them", async () => {
    const s = server();
    s.idleMs = IDLE;
    await openReporter();
    await readIt();
    await wait(IDLE - 20_000);
    expect(locked()).toBeNull();
    expect(document.body).toHaveTextContent(WORDS);
    await wait(31_000);
    expect(locked()).not.toBeNull();
    expect(document.body).not.toHaveTextContent(WORDS);
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(screen.getByText(NOTICE + CLEARED)).toBeInTheDocument();
    // The read has ended: nothing pings or refreshes any more.
    const reporter = () => s.calls.filter((c) => c.includes(` /reporters/${STUDIO.key}`));
    const after = reporter().length;
    await wait(60_000);
    expect(reporter()).toHaveLength(after);
    expect(posts(s, "read")).toHaveLength(1);
  });

  it("still says the words were cleared when a second read is refused after the lock", async () => {
    const s = server();
    await openReporter();
    await readIt();
    s.holdPeers = true;
    await wait(10_000);
    s.unlocked = false;
    await wait(10_000);
    expect(locked()).not.toBeNull();
    await act(async () => s.held.splice(0).forEach((go) => go()));
    await wait(1_000);
    expect(screen.getByText(NOTICE + CLEARED)).toBeInTheDocument();
    expect(s.calls.filter((c) => c === "POST /unlock/from-respond")).toHaveLength(1);
  });

  it("lets a signed-in Administrator back in at each idle lock, with the words gone", async () => {
    const s = server();
    s.idleMs = IDLE;
    s.respondAdmin = true;
    await openReporter();
    await readIt();
    s.holdReopen = true;
    const reopened = () => s.calls.filter((c) => c === "POST /unlock/from-respond").length;
    const letIn = async () => {
      await act(async () => s.held.splice(0).forEach((go) => go()));
      await screen.findByRole("navigation", { name: "Admin sections" });
    };
    await wait(IDLE + 30_000);
    expect(reopened()).toBe(1);
    expect(document.body).not.toHaveTextContent(WORDS);
    await letIn();
    expect(locked()).toBeNull();
    expect(document.body).not.toHaveTextContent(WORDS);
    // Back on the list, which asks again by itself too, so it locks and reopens a second time.
    await wait(IDLE + 30_000);
    expect(reopened()).toBe(2);
    await letIn();
  });

  it("marks every refresh of the reporter's page as its own, and nothing a person does", async () => {
    const s = server();
    await openReporter();
    expect(s.background).toEqual([]);
    await readIt();
    await wait(20_000);
    expect(new Set(s.background)).toEqual(new Set([`GET /reporters/${STUDIO.key}`, `GET /reporters/${STUDIO.key}/peers`]));
  });

  it("counts what a person does, so Admin stays open for 10 minutes after it", async () => {
    const s = server();
    s.idleMs = IDLE;
    await openReporter();
    await wait(IDLE - 60_000);
    await readIt();
    await wait(IDLE - 20_000);
    expect(locked()).toBeNull();
    expect(document.body).toHaveTextContent(WORDS);
    fireEvent.click(within(section()).getAllByRole("button", { name: "Stop reading" })[0]!);
  });

  it.each([
    ["the Reporters list", /^Reporters/],
    ["About", /^About/],
    ["Data", /^Data/],
    ["Stored activity", /^Stored activity/],
  ])("locks %s too, though it asks again by itself", async (_, name) => {
    const s = server();
    s.idleMs = IDLE;
    render(<AdminView />);
    fireEvent.click(await screen.findByRole("button", { name }));
    await wait(IDLE + 40_000);
    expect(locked()).not.toBeNull();
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
  });
});
