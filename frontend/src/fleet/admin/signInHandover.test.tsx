// Admin when it changes hands (#1547): the console's sign-in moves to another person, or another Administrator opens Admin in this browser. What is on screen for the
// one before (a person's words, a token shown once) goes; the record of a read stays, and nothing is read again for the next.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminView } from "./AdminView";
import { fakeServer, type FakePeerRef } from "./fakeAdmin";

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}

const person = (name: string, id: number) => ({ enabled: true, signedIn: true, name, id, admin: true });
const ROOT = person("Root", 1);
const PAT = person("Pat", 2);
const NOBODY = { enabled: true, signedIn: false, name: null, id: null, admin: false };
let me: unknown = ROOT;

const STUDIO: FakePeerRef = { key: "9f3a1c7d2e40", machine: "studio-m2", owner: "Dana", adminSecret: false, os: "macOS 26.1", peers: true, version: "0.16.0" };
const CI: FakePeerRef = { key: "lnx01", machine: "ci-01", owner: "Dana", adminSecret: false, os: "Ubuntu 24.04", peers: true, version: "0.16.0" };
const WORDS = "The v2 invoice routes are in. Should I?";
const end = (machine: string, name: string | null) => ({ machine, name });

function server(own = false) {
  const s = fakeServer({ unlocked: true });
  s.me = 1;
  s.features["peer-messaging"] = true;
  s.peerLimits = { roundTrips: 10, perMinute: 6, maxChars: 20_000, retainDays: 30 };
  const message = { id: "m1", kind: "message", at: 90_000, from: end("studio-m2", "api-refactor"), to: end("ci-01", "release-notes"), fromKey: STUDIO.key, toKey: CI.key, level: null, by: "api-refactor", text: WORDS, reason: null };
  s.peers = { reporters: [STUDIO, CI], rights: [], requests: [message], trust: false, viewer: own ? "Dana" : "Root", own };
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/respond/me") ? Promise.resolve(new Response(JSON.stringify(me), { headers: { "Content-Type": "application/json" } })) : inner(input, init),
  );
  return s;
}

beforeEach(() => {
  me = ROOT;
  localStorage.clear();
  window.history.replaceState(null, "", "#/admin");
  vi.stubGlobal("EventSource", QuietSource);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "#/");
});

/** The tab is hidden and shown again, which asks the server who is signed in. */
async function lookAgain() {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  for (const v of ["hidden", "visible"] as const) {
    visibility.mockReturnValue(v);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
  }
  visibility.mockRestore();
}
async function signIn(who: unknown) {
  me = who;
  await lookAgain();
}

const TOKEN = /pdm_aaaaaaaaaaaa_/;
/** Admin open for the console's person, with the sign-in known. */
async function opened(s: ReturnType<typeof server>) {
  render(<AdminView />);
  await screen.findByRole("navigation", { name: "Admin sections" });
  await waitFor(() => expect(s.calls.length).toBeGreaterThan(1));
  await act(async () => undefined);
}
async function createDana() {
  fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Dana" } });
  fireEvent.click(screen.getByRole("button", { name: "Create user" }));
  await screen.findByText(TOKEN);
}
async function readDanasWords(own = false) {
  fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
  fireEvent.click(await screen.findByRole("button", { name: own ? /^Show message/ : /^Read message/ }));
  if (!own) fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Read and tell Dana" }));
  await screen.findByText(WORDS);
}
const reads = (s: ReturnType<typeof server>) => s.calls.filter((c) => c.startsWith("POST ") && c.endsWith("/read")).length;

describe("Admin, when the console's sign-in moves to another person", () => {
  it("takes the token shown once off the page", async () => {
    const s = server();
    await opened(s);
    await createDana();
    await signIn(PAT);
    await waitFor(() => expect(screen.queryByText(TOKEN)).toBeNull());
  });

  it("keeps it through a sign-out and the same person signing in again, who may have just made their own new token", async () => {
    const s = server();
    await opened(s);
    await createDana();
    await signIn(NOBODY);
    expect(screen.getByText(TOKEN)).toBeInTheDocument();
    await signIn(ROOT);
    expect(screen.getByText(TOKEN)).toBeInTheDocument();
    await signIn(NOBODY);
    await signIn(PAT);
    await waitFor(() => expect(screen.queryByText(TOKEN)).toBeNull());
  });

  it.each([
    ["another signs in", PAT],
    ["the one reading signs out", NOBODY],
  ])("clears a person's words and ends the read when %s, reading nothing again", async (_what, who) => {
    const s = server();
    await opened(s);
    await readDanasWords();
    await signIn(who);
    await waitFor(() => expect(screen.queryByText(WORDS)).toBeNull());
    expect(screen.queryByTestId("admin-request-banner")).toBeNull();
    expect(screen.getByText(/Who is signed in changed, so the words were cleared and the read has ended\. It stays recorded, and Dana still gets the line saying they were read\./)).toBeInTheDocument();
    expect(reads(s)).toBe(1);
  });

  it("clears an Administrator's own words too, which tell nobody", async () => {
    const s = server(true);
    await opened(s);
    await readDanasWords(true);
    await signIn(PAT);
    await waitFor(() => expect(screen.queryByText(WORDS)).toBeNull());
    expect(screen.getByText("Who is signed in changed, so the words were cleared.")).toBeInTheDocument();
    expect(reads(s)).toBe(1);
  });

  it("does not draw words that arrive after the person who asked has left", async () => {
    const s = server();
    s.holdRead = true;
    await opened(s);
    fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Read message…/ }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Read and tell Dana" }));
    await waitFor(() => expect(s.held).toHaveLength(1));
    await signIn(PAT);
    await act(async () => s.held.forEach((go) => go()));
    await act(async () => undefined);
    expect(screen.queryByText(WORDS)).toBeNull();
  });
});

describe("Admin, when the server has ended its session because another person signed in (#1547)", () => {
  const LOCKED = "Someone else signed in to the console, so Admin is locked. Sign in with your name and token to continue.";
  /** What the server does at another person's sign-in. The newcomer may be an Administrator: the open page still stops at the lock screen. */
  const ended = (s: ReturnType<typeof server>) => {
    s.unlocked = false;
    s.endedByAnother = true;
    s.respondAdmin = true;
  };
  const onLockScreen = async (s: ReturnType<typeof server>) => {
    await screen.findByRole("button", { name: "Unlock Admin" });
    expect(screen.getByText(LOCKED)).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Admin sections" })).toBeNull();
    expect(screen.queryByText(TOKEN)).toBeNull();
    expect(s.calls).not.toContain("POST /unlock/from-respond");
  };

  it("goes to the lock screen as soon as the console's person changes, with nothing left on it", async () => {
    const s = server();
    await opened(s);
    await createDana();
    ended(s);
    await signIn(PAT);
    await onLockScreen(s);
  });

  it("says the same, and reopens nothing, when the next thing the page asks is what finds the session gone", async () => {
    const s = server();
    await opened(s);
    await createDana();
    ended(s);
    fireEvent.click(within(screen.getByRole("navigation", { name: "Admin sections" })).getByRole("button", { name: /^Groups/ }));
    await onLockScreen(s);
  });
});

describe("Admin > Archived channels, when Admin changes hands (#1496, #1547)", () => {
  const NAME = "crew-1800000000002";
  /** The question before a permanent delete, open on the one archived channel. */
  async function asking(s: ReturnType<typeof server>) {
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    s.archived = [{ id: 2, name: NAME, group: "crew", archivedAt: 1_800_000_000_002, archivedById: 5, archivedByName: "Dana", people: 3, messages: 12, request: null }];
    await opened(s);
    fireEvent.click(await screen.findByRole("button", { name: /^Archived channels/ }));
    await screen.findByRole("table", { name: "Archived channels" });
    const ask = () => screen.getAllByRole("menuitem", { hidden: true }).find((b) => /permanent|Delete permanently/i.test(b.textContent!))!;
    await waitFor(() => expect(ask()).not.toBeDisabled());
    fireEvent.click(ask());
    await screen.findByRole("dialog");
  }
  const deletes = (s: ReturnType<typeof server>) => s.calls.filter((c) => c.includes("/delete-request")).length;

  it("takes the delete question off the page when another person signs in to the console, and sends nothing", async () => {
    const s = server();
    await asking(s);
    s.unlocked = false;
    s.endedByAnother = true;
    await signIn(PAT);
    await screen.findByRole("button", { name: "Unlock Admin" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(NAME)).toBeNull();
    expect(deletes(s)).toBe(0);
  });

  it("takes it off when another Administrator opens Admin in this browser", async () => {
    const s = server();
    await asking(s);
    s.me = 2;
    await lookAgain();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(deletes(s)).toBe(0);
  });
});

describe("Admin, when another Administrator opens it in this browser", () => {
  it("takes the token and the words of the one before off the page", async () => {
    const s = server();
    await opened(s);
    await createDana();
    await readDanasWords();
    s.me = 2;
    await lookAgain();
    await waitFor(() => expect(screen.queryByText(TOKEN)).toBeNull());
    expect(screen.queryByText(WORDS)).toBeNull();
    expect(reads(s)).toBe(1);
  });

  it("keeps both while it is the same Administrator, and asks about it without counting as activity", async () => {
    const s = server();
    await opened(s);
    await createDana();
    await lookAgain();
    await act(async () => undefined);
    expect(screen.getByText(TOKEN)).toBeInTheDocument();
    expect(s.calls.filter((c) => c === "GET /session").length).toBeGreaterThan(1);
  });
});
