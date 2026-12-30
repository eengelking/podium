// Admin > Memories (#1403, mockup/podium-admin-memories.html): People's memories, a person's list and one memory as told reads, a project's memories and log as a member and as an Admin who is not, delete and purge,
// and Memory settings, over a small in-memory server that answers as the real one does: a 409 `confirm` until the request carries `confirm=1`, and nothing in any answer that is a memory's text beyond the read itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { resetNoticeBoard, useNotices } from "../components/noticeStore";
import { AdminError, type AdminApi } from "./adminApi";
import type { ListedMemory, ReadConfirm } from "./brainAdmin";
import { confirmOf, codeOfRefusal, toldNames } from "./brainAdmin";
import { MemorySettingsTab } from "./MemorySettingsTab";
import { PeopleMemoriesTab } from "./PeopleMemories";
import { ProjectMemoriesPage } from "./ProjectMemories";
import { READ_PING_MS as KEEP_ALIVE_MS } from "../readPing";


/** The lower-right card that stays until its X after a purge (#1683): the Admin still has to rotate the secret. */
const purgeCards = () => {
  const hook = renderHook(() => useNotices());
  const found = hook.result.current.filter((n) => n.name === "Purged. Now rotate the secret" && n.keeps);
  hook.unmount();
  return found;
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetNoticeBoard();
});
beforeEach(() => localStorage.clear());

const NOW = new Date(2026, 11, 9, 14, 13).getTime();
const confirmBody = (over: Partial<ReadConfirm> = {}): ReadConfirm => ({
  who: { names: ["Sam"], more: 0 }, console: "Dana (an Admin) is reading your memories.", reporter: "Dana (an Admin) is reading your memories.", sessions: 1, empty: false, noSession: false, ...over,
});
const row = (id: string, over: Partial<ListedMemory> = {}): ListedMemory => ({
  id, type: "feedback", state: "active", name: `feedback_${id}`, description: `About ${id}`, tags: ["api"], createdAt: NOW - 9e8, updatedAt: NOW - 1e8, checkedAt: null, project: { id: 3, name: "podium" }, ...over,
});

interface Opts {
  member?: boolean;
  /** The refusal a delete gets. */
  refuse?: [number, string, Record<string, unknown>?];
  confirm?: ReadConfirm;
  memories?: ListedMemory[];
  memory?: Record<string, unknown>;
  people?: { id: number; name: string; revoked: boolean; memories: number; trashed: number }[];
  counted?: number;
  /** Who a person's list says is told; none for an Admin's own list. */
  told?: { names: string[]; more: number };
  /** Why a flagged memory was flagged, as a page the Admin may read answers it (#1586). */
  flaggedBy?: { personId: number; person: string; at: number; reason: string | null }[];
  /** What a project list row carries beyond the usual (a member Admin's flagged row, #1586). */
  listRow?: Partial<ListedMemory>;
  /** The confirmation of one memory, who else a read of it told and the names it links to (#1850). */
  confirmMemory?: ReadConfirm;
  alsoTold?: Record<string, unknown>[];
  linkNames?: Record<string, string>;
}
function server(o: Opts = {}) {
  const calls: string[] = [];
  const bodies: Record<string, unknown> = {};
  const need = (path: string, quiet = false) => {
    if (o.confirmMemory && path.startsWith("/brain/memories/") && !path.includes("confirm=1")) throw new AdminError(409, "confirm it", undefined, { ok: false, code: "confirm", confirm: o.confirmMemory });
    if (quiet || path.includes("confirm=1")) return;
    const maintainers = confirmBody({ who: { names: ["Ed", "Kim"], more: 0 } });
    throw new AdminError(409, "confirm it", undefined, { ok: false, code: "confirm", confirm: o.confirm ?? (path.includes("/projects/") || path.includes("p1") ? maintainers : confirmBody()) });
  };
  const memories = o.memories ?? [row("m1"), row("m2", { state: "trashed", trashedAt: NOW - 1e6, trashedByName: "Dana", endsAt: NOW + 1e9, project: null })];
  const api = (async (method: string, path: string, body?: unknown) => {
    const url = path.split("?")[0]!;
    calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
    bodies[`${method} ${url}`] = body;
    if (o.refuse && (method === "DELETE" || url.startsWith("/brain/purge"))) throw new AdminError(o.refuse[0], o.refuse[1], undefined, o.refuse[2]);
    if (url === "/brain/people")
      return { ok: true, total: o.people?.length ?? 60, page: 1, pageSize: 25, sort: "name", dir: "asc", ...(o.counted ? { counted: o.counted } : {}), rows: o.people ?? [{ id: 7, name: "Sam", revoked: false, memories: 3, trashed: 1 }, { id: 8, name: "Kim", revoked: true, memories: 0, trashed: 0 }] };
    if (/^\/brain\/people\/\d+\/memories$/.test(url)) {
      need(path);
      return { ok: true, person: { id: 7, name: "Sam" }, total: 60, page: 1, pageSize: 25, sort: "changed", dir: "desc", counts: { memories: 1, trashed: 1 }, rows: memories, told: o.told ?? { names: ["Sam"], more: 0 }, sessions: 1 };
    }
    if (/^\/brain\/(people|projects)\/\d+\/reading$/.test(url)) return { ok: true };
    if (method === "DELETE") return { ok: true, id: url.slice(-2), trashedAt: NOW, endsAt: NOW + 3e9, told: 1, sessions: 1, asMaintainer: !!o.member };
    if (url.startsWith("/brain/purge/")) return { ok: true, id: url.slice(-2), versions: 2, requests: 0, told: 1, sessions: 1, asMaintainer: !!o.member, note: "rotate" };
    if (url === "/brain/memories/m1" || url === "/brain/memories/m2" || url === "/brain/memories/p1") {
      need(path, o.member);
      return {
        ok: true,
        memory: { id: url.slice(-2), kind: url.endsWith("p1") ? "project" : "personal", person: { id: 7, name: "Sam" }, project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "feedback_api", description: "Say what to do", body: "First line.\n\nSecond paragraph.", tags: ["api"], createdAt: NOW - 9e8, updatedAt: NOW - 1e8, checkedAt: null, writtenByName: "Sam", resources: [{ id: "r1", name: "notes.md", description: "Notes", content: "resource text" }], references: [], ...(o.member ? { weight: 4.25, lastUsed: NOW } : {}), ...o.memory },
        versions: [{ id: "v2", t: NOW - 1e8, authorKind: "person", authorName: "Sam", current: true }, { id: "v1", t: NOW - 9e8, authorKind: "agent", authorName: null, current: false }],
        told: o.member ? { names: [], more: 0 } : { names: ["Sam"], more: 0 },
        ...(o.flaggedBy ? { flaggedBy: o.flaggedBy } : {}),
        ...(o.linkNames ? { linkNames: o.linkNames } : {}),
        ...(o.alsoTold ? { alsoTold: o.alsoTold } : {}),
      };
    }
    if (url === "/brain/memories/gone") return { ok: true, memory: { id: "gone", kind: "personal", state: "deleted", deletedAt: NOW, deletedByName: "Dana", reason: "a key leaked", code: "secret" } };
    if (url === "/brain/memories/gone2") return { ok: true, memory: { id: "gone2", kind: "personal", state: "deleted", deletedAt: NOW, deletedByName: null, reason: null, code: "expired" } };
    if (url === "/brain/memories/gone3") return { ok: true, memory: { id: "gone3", kind: "personal", state: "deleted", deletedAt: NOW, deletedByName: "Sam", reason: null, code: "person" } };
    if (url === "/brain/memories/gone4") return { ok: true, memory: { id: "gone4", kind: "personal", state: "deleted", deletedAt: NOW, deletedByName: null, reason: null, code: null } };
    if (url === "/brain/memories/p1/log") {
      need(path, o.member);
      return { ok: true, total: 60, page: 1, pageSize: 25, entries: [{ id: 1, t: NOW, act: "open", memoryId: "p1", personId: 7, agentName: "claude", loadedCount: null }, { id: 2, t: NOW - 1e6, act: "weird", memoryId: "p1", personId: null, agentName: null, loadedCount: null }] };
    }
    if (url === "/brain/projects/3/memories" && path.includes("q=boom")) {
      need(path, o.member);
      throw new AdminError(422, "What you searched for looks like it holds a secret.", undefined, { ok: false, code: "secret-found" });
    }
    if (url === "/brain/projects/3/memories" && path.includes("q=")) {
      need(path, o.member);
      return { ok: true, project: { id: 3, name: "podium" }, total: 1, page: 1, pageSize: 1, sort: "relevance", member: o.member ?? false, search: { q: "deploy", more: path.includes("q=many") }, rows: [{ id: "p9", type: "project", state: "active", name: "release train", description: "how deploys ship", tags: ["ops"], updatedAt: NOW - 1e6, checkedAt: null, writtenByName: "Sam", ...(o.member ? { weight: 2.5 } : {}) }], told: o.member ? { names: [], more: 0 } : { names: ["Ed", "Kim"], more: 0 } };
    }
    if (url === "/brain/projects/3/memories") {
      need(path, o.member);
      return { ok: true, project: { id: 3, name: "podium" }, total: 60, page: 1, pageSize: 25, sort: "changed", member: o.member ?? false, rows: [{ ...row("p1"), project: undefined, writtenByName: "Sam", ...o.listRow, ...(o.member ? { weight: 4.25, lastUsed: NOW } : {}) }], told: o.told ?? (o.member ? { names: [], more: 0 } : { names: ["Ed", "Kim"], more: 0 }) };
    }
    if (url === "/brain/projects/3/log") {
      need(path, o.member);
      return { ok: true, total: 60, page: 1, pageSize: 25, entries: [{ id: 1, t: NOW, act: "open", memoryId: "p1", personId: 7, agentName: "claude", loadedCount: null }, { id: 2, t: NOW, act: "session-load", memoryId: null, personId: 7, agentName: null, loadedCount: 4 }, { id: 3, t: NOW, act: "search", memoryId: null, personId: null, agentName: null, loadedCount: null }, { id: 4, t: NOW, act: "search", memoryId: null, personId: 7, agentName: null, loadedCount: 2, ...(o.member ? { query: "deploy keys" } : {}) }] };
    }
    throw new Error(`unhandled ${method} ${path}`);
  }) as unknown as AdminApi;
  return { api, calls, bodies };
}
type Verb = Parameters<AdminApi>[0];
const noop = () => undefined;
/** Catches the 15 second timers a read starts, so a test fires one by hand and never waits on a clock. */
function keepAliveTimers() {
  const fns = new Map<number, () => void>();
  let n = 1000;
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
    if (ms !== KEEP_ALIVE_MS) return realSet(fn, ms);
    fns.set(++n, fn);
    return n as unknown as ReturnType<typeof setInterval>;
  }) as typeof setInterval);
  vi.spyOn(globalThis, "clearInterval").mockImplementation(((id?: number) => (id !== undefined && fns.has(id) ? fns.delete(id) : realClear(id))) as typeof clearInterval);
  return { fire: () => act(async () => void [...fns.values()].forEach((f) => f())), open: () => fns.size };
}
const yes = async () => fireEvent.click(await screen.findByTestId("read-confirm-yes"));
const readSam = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
  await yes();
  await screen.findByRole("table", { name: "Memories of Sam" });
};

describe("the words of a refusal", () => {
  it("reads a confirmation and a code from a refusal, and names who is told", () => {
    const e = new AdminError(409, "x", undefined, { code: "confirm", confirm: confirmBody() });
    expect(confirmOf(e)?.who.names).toEqual(["Sam"]);
    expect(confirmOf(new AdminError(409, "x", undefined, { code: "other" }))).toBeNull();
    expect(confirmOf(new Error("x"))).toBeNull();
    expect(confirmOf(new AdminError(409, "x", undefined, { code: "confirm" }))).toBeNull();
    expect(codeOfRefusal(e)).toBe("confirm");
    expect(codeOfRefusal(new Error("x"))).toBeNull();
    expect(toldNames({ names: [], more: 0 })).toBe("");
    expect(toldNames({ names: ["A"], more: 0 })).toBe("A");
    expect(toldNames({ names: ["A", "B"], more: 0 })).toBe("A and B");
    expect(toldNames({ names: ["A", "B", "C"], more: 2 })).toBe("A, B, C and 2 more");
  });
});

describe("People's memories", () => {
  it("lists people with counts only, sorts, finds a person by name, and offers no read of a person with nothing", async () => {
    const s = server({ counted: 1000 });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    const t = await screen.findByRole("table", { name: "People and how many memories each holds" });
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([expect.stringMatching(/^Person/), expect.stringMatching(/^Memories/), expect.stringMatching(/^Recently deleted/), "Actions"]);
    expect(within(t).getByText("Revoked")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read Kim's memories" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Read Sam's memories" })).toBeEnabled();
    expect(screen.getByText("Sorted by a count over the first 1000 people.")).toBeInTheDocument();
    expect(screen.getByText(/votes are theirs alone/)).toBeInTheDocument();
    fireEvent.click(within(t).getByRole("button", { name: /^Memories/ }));
    await waitFor(() => expect(s.calls.some((c) => c.includes("sort=memories&dir=asc"))).toBe(true));
    fireEvent.change(screen.getByLabelText("Find a person"), { target: { value: " sa " } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("q=sa"));
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("pageSize=50"));
  });

  it("says what an empty list and an unfound person mean, and when it cannot read", async () => {
    render(<PeopleMemoriesTab api={server({ people: [] }).api} onLocked={noop} />);
    expect(await screen.findByText("No people yet")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Find a person"), { target: { value: "zz" } });
    expect(await screen.findByText("No person matches")).toBeInTheDocument();
    cleanup();
    const bad = (async () => {
      throw new AdminError(500, "down");
    }) as unknown as AdminApi;
    render(<PeopleMemoriesTab api={bad} onLocked={noop} />);
    expect(await screen.findByText(/Could not load people \(down\)/)).toBeInTheDocument();
  });

  it("asks before it reads a person's list, says who is told and what they see, and reads nothing when the Admin says cancel", async () => {
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Read Sam's memories?" });
    expect(within(dialog).getByText("Sam is told.")).toBeInTheDocument();
    const see = within(dialog).getByTestId("read-confirm-see");
    expect(see).toHaveTextContent("A red notice while you read: Dana (an Admin) is reading your memories.");
    expect(see).toHaveTextContent("podium-reporter shows them: Dana (an Admin) is reading your memories. The agent never gets this message. 1 live session shows it now.");
    expect(see).toHaveTextContent("They see it the next time they open the console or start a session.");
    expect(screen.getByText("Waiting for your answer to open Sam's memories.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("table", { name: "People and how many memories each holds" })).toBeInTheDocument();
    expect(s.calls.some((c) => c.includes("confirm=1"))).toBe(false);
  });

  it("says when none of the people told has a session, and counts several live sessions", async () => {
    const s = server({ confirm: confirmBody({ noSession: true, sessions: 3 }) });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    const see = await screen.findByTestId("read-confirm-see");
    expect(see).toHaveTextContent("None of them has a session open now");
    expect(see).toHaveTextContent("3 live sessions show it now.");
  });

  it("reads a person's list after a yes with the red line, no search, no filter and no edit, sorts by a date or state, and stops reading", async () => {
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    expect(s.calls.some((c) => c.startsWith("GET /brain/people/7/memories?page=1&pageSize=25&sort=changed&dir=desc&confirm=1"))).toBe(true);
    const banner = screen.getByTestId("read-banner");
    expect(banner).toHaveTextContent("Reading Sam's memories as an Admin. You cannot add or edit.");
    expect(banner).toHaveTextContent("Sam is told while you read, in the console and in their session, and a line stays afterward.");
    const t = screen.getByRole("table", { name: "Memories of Sam" });
    expect(within(t).getByText("About m1")).toBeInTheDocument();
    expect(within(t).getByText("Deleted")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    const sort = screen.getByLabelText("Sort by") as HTMLSelectElement;
    fireEvent.change(sort, { target: { value: "state:asc" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("sort=state&dir=asc"));
    fireEvent.click(within(await screen.findByRole("table", { name: "Memories of Sam" })).getByRole("button", { name: /^Changed/ }));
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("sort=changed&dir=asc"));
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("pageSize=50"));
    fireEvent.click(screen.getByRole("button", { name: "Stop reading" }));
    expect(await screen.findByRole("table", { name: "People and how many memories each holds" })).toBeInTheDocument();
  });

  it("asks again when the same person is opened again after Stop reading", async () => {
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    // A person takes longer than a frame to click: let the page's own effects settle first, as they do in a browser.
    await act(async () => undefined);
    fireEvent.click(screen.getByRole("button", { name: "Stop reading" }));
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    expect(await screen.findByRole("alertdialog", { name: "Read Sam's memories?" })).toBeInTheDocument();
    expect(screen.getByTestId("read-confirm-yes")).toBeInTheDocument();
    // The Admin board draws the answer first, and Cancel after it.
    expect(within(screen.getByRole("alertdialog")).getAllByRole("button").map((b) => b.textContent).filter((t) => t !== "✕" && t !== "").slice(-1)).toEqual(["Cancel"]);
  });

  it("draws no red 'is told' banner on an Admin's own list, where no one is told", async () => {
    const s = server({ told: { names: [], more: 0 } });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    expect(screen.queryByTestId("read-banner")).toBeNull();
    expect(screen.getByRole("table", { name: "Memories of Sam" })).toBeInTheDocument();
  });

  it("pings the server every 15 seconds while a list is open, so the person keeps seeing it, and stops when it closes", async () => {
    const k = keepAliveTimers();
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    const pings = () => s.calls.filter((c) => c.startsWith("POST /brain/people/7/reading")).length;
    expect(k.open()).toBe(1);
    expect(pings()).toBe(0);
    await k.fire();
    await k.fire();
    expect(pings()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: "All people" }));
    expect(k.open()).toBe(0);
  });

  it("says when a person has no memory, and why a read was refused", async () => {
    const s = server({ memories: [] });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    await yes();
    expect(await screen.findByText("No memories")).toBeInTheDocument();
    cleanup();
    const api = (async () => {
      throw new AdminError(503, "This read cannot be recorded, so it was not made.", undefined, { code: "not-recorded" });
    }) as unknown as AdminApi;
    render(<PeopleMemoriesTab api={server().api} onLocked={noop} />);
    cleanup();
    const refused = server();
    const wrapped = (async (m: Verb, p: string, b?: unknown) => (p.startsWith("/brain/people/7/memories") ? api(m, p, b) : refused.api(m, p, b))) as unknown as AdminApi;
    render(<PeopleMemoriesTab api={wrapped} onLocked={noop} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    expect(await screen.findByTestId("read-error")).toHaveTextContent("This read cannot be recorded, so it was not made.");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("table", { name: "People and how many memories each holds" })).toBeInTheDocument();
  });

  it("locks Admin when the session is gone", async () => {
    const onLocked = vi.fn();
    const api = (async (_m: string, p: string) => {
      if (p.startsWith("/brain/people/7")) throw new AdminError(401, "locked");
      return { ok: true, total: 1, page: 1, pageSize: 25, sort: "name", dir: "asc", rows: [{ id: 7, name: "Sam", revoked: false, memories: 1, trashed: 0 }] };
    }) as unknown as AdminApi;
    render(<PeopleMemoriesTab api={api} onLocked={onLocked} />);
    fireEvent.click(await screen.findByRole("button", { name: "Read Sam's memories" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("opens one memory after its own confirmation: the text as text, resources, history and details, and back to the list without asking again", async () => {
    const s = server({ memory: { body: "<b>not markup</b>\n\nSecond.", tags: [] } });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_m1?" });
    expect(within(dialog).getByText("Sam is told")).toBeInTheDocument();
    await yes();
    expect(await screen.findByTestId("memory-body")).toHaveTextContent("<b>not markup</b>");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("feedback_api");
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Reading Sam's memories as an Admin");
    expect(screen.getByText("notes.md")).toBeInTheDocument();
    expect(screen.getByText("resource text")).toBeInTheDocument();
    expect(screen.getByText("Current version")).toBeInTheDocument();
    expect(screen.getByText("Earlier version")).toBeInTheDocument();
    expect(screen.getByText("Owner")).toBeInTheDocument();
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(screen.getByText(/You cannot edit it, vote on it or share it/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Edit|^Restore|^Pin/ })).toBeNull();
    fireEvent.click(screen.getByTestId("memory-back"));
    expect(await screen.findByRole("table", { name: "Memories of Sam" })).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // Cancelling the confirmation of a memory goes back to the list.
    fireEvent.click(screen.getByTestId("memory-open-m2"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("table", { name: "Memories of Sam" })).toBeInTheDocument();
  });

  it("stops reading from a memory, and shows a purged memory as a record with no text", async () => {
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    await yes();
    await screen.findByTestId("memory-body");
    fireEvent.click(screen.getByRole("button", { name: "Stop reading" }));
    expect(await screen.findByRole("table", { name: "People and how many memories each holds" })).toBeInTheDocument();
    cleanup();
    const gone = server({ memories: [row("gone")] });
    render(<PeopleMemoriesTab api={gone.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-gone"));
    expect(await screen.findByText("Only a record is left. It has no text and cannot be restored.")).toBeInTheDocument();
    expect(screen.getByText("Dana, " + new Date(NOW).toLocaleDateString("en-US", { month: "short" }), { exact: false })).toBeInTheDocument();
    expect(screen.getByText("a key leaked")).toBeInTheDocument();
    expect(screen.getByText(/Rotate the secret/)).toBeInTheDocument();
    expect(screen.queryByTestId("memory-body")).toBeNull();
  });

  it("says why a purged memory was removed in plain words when nobody typed a reason, and never says to rotate a secret that was not one", async () => {
    const cases: [string, string, string | null][] = [
      ["gone2", "Purged when its time in Recently deleted ran out", "Purged when its time in Recently deleted ran out."],
      ["gone3", "Purged when its owner was deleted", "Purged when its owner was deleted."],
      ["gone4", "Purged", null],
    ];
    for (const [id, heading, words] of cases) {
      const s = server({ memories: [row(id)] });
      render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
      await readSam();
      fireEvent.click(screen.getByTestId(`memory-open-${id}`));
      expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
      if (words) expect(screen.getByText(words)).toBeInTheDocument();
      else expect(screen.queryByText("Reason")).toBeNull();
      expect(screen.queryByText(/Rotate the secret/)).toBeNull();
      cleanup();
    }
  });

  it("shows the reason an Admin gave on a trashed memory, on its row and on its page", async () => {
    const s = server({ memories: [row("m2", { state: "trashed", trashedAt: NOW - 1e6, trashedByName: "Dana", trashReason: "named a supplier's price", endsAt: NOW + 1e9 })], memory: { state: "trashed", trashedAt: NOW - 1e6, trashedByName: "Dana", trashReason: "named a supplier's price", endsAt: NOW + 1e9 } });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    expect(screen.getByText("Reason: named a supplier's price")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("memory-open-m2"));
    await yes();
    expect(await screen.findByTestId("memory-deleted")).toHaveTextContent("Reason: named a supplier's price");
  });

  it("deletes from the Actions menu with a reason that is required, told to the person, refusing a reason that looks like a secret", async () => {
    const s = server({ refuse: undefined });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    const menu = within(screen.getByRole("table", { name: "Memories of Sam" }).querySelectorAll("tr")[1]! as HTMLElement);
    fireEvent.click(menu.getByRole("menuitem", { name: "Delete…" }));
    const d = await screen.findByRole("alertdialog", { name: "Delete feedback_m1?" });
    expect(within(d).getByText(/Sam can restore it\. Podium never deletes a file on a person's machine\. Sam is told, with your name and your reason\./)).toBeInTheDocument();
    fireEvent.click(within(d).getByRole("button", { name: "Delete and tell Sam" }));
    expect(await within(d).findByText("Write a reason.")).toBeInTheDocument();
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "  stale  " } });
    expect(within(d).queryByText("Write a reason.")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Delete and tell Sam" }));
    await waitFor(() => expect(s.calls).toContain('DELETE /brain/memories/m1 {"reason":"stale"}'));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("purges for an exposed secret with the rotate warning, and shows the server's refusal of a reason that holds a secret", async () => {
    const s = server({ refuse: [422, "The reason looks like it holds a secret (aws). Say why without it.", { code: "secret-found" }] });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    const rows = screen.getByRole("table", { name: "Memories of Sam" }).querySelectorAll("tr");
    fireEvent.click(within(rows[1]! as HTMLElement).getByRole("menuitem", { name: "Purge: exposed secret…" }));
    const d = await screen.findByRole("alertdialog", { name: "Purge feedback_m1: exposed secret" });
    expect(within(d).getByText(/Every copy is removed at once and cannot be restored/)).toBeInTheDocument();
    expect(within(d).getByText("Rotate the secret.")).toBeInTheDocument();
    expect(within(d).getByText("Say what leaked and where, never the value itself.")).toBeInTheDocument();
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "AKIAABCDEFGH leaked" } });
    fireEvent.click(within(d).getByRole("button", { name: "Purge" }));
    expect(await within(d).findByText(/looks like it holds a secret/)).toBeInTheDocument();
    expect(within(d).getByLabelText("Reason")).toHaveAttribute("aria-invalid", "true");
    // A trashed memory cannot be deleted again: only a purge is offered.
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    expect(within(rows[2]! as HTMLElement).queryByRole("menuitem", { name: "Delete…" })).toBeNull();
  });

  it("purges for real, and locks Admin when the session is gone mid-delete", async () => {
    const s = server();
    const onLocked = vi.fn();
    render(<PeopleMemoriesTab api={s.api} onLocked={onLocked} />);
    await readSam();
    const rows = screen.getByRole("table", { name: "Memories of Sam" }).querySelectorAll("tr");
    fireEvent.click(within(rows[1]! as HTMLElement).getByRole("menuitem", { name: "Purge: exposed secret…" }));
    const d = await screen.findByRole("alertdialog");
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "key in the text" } });
    fireEvent.click(within(d).getByRole("button", { name: "Purge" }));
    await waitFor(() => expect(s.calls).toContain('POST /brain/purge/m1 {"reason":"key in the text"}'));
    await waitFor(() => expect(purgeCards()).toHaveLength(1));
    cleanup();
    const locked = server({ refuse: [401, "locked"] });
    render(<PeopleMemoriesTab api={locked.api} onLocked={onLocked} />);
    await readSam();
    fireEvent.click(within(screen.getByRole("table", { name: "Memories of Sam" }).querySelectorAll("tr")[1]! as HTMLElement).getByRole("menuitem", { name: "Delete…" }));
    const d2 = await screen.findByRole("alertdialog");
    fireEvent.change(within(d2).getByLabelText("Reason"), { target: { value: "stale" } });
    fireEvent.click(within(d2).getByRole("button", { name: "Delete and tell Sam" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("deletes and purges from a memory's own page, as the server answers", async () => {
    const s = server();
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    await yes();
    await screen.findByTestId("memory-body");
    fireEvent.click(screen.getByTestId("memory-delete"));
    let d = await screen.findByRole("alertdialog");
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "wrong" } });
    fireEvent.click(within(d).getByRole("button", { name: "Delete and tell Sam" }));
    await waitFor(() => expect(s.calls).toContain('DELETE /brain/memories/m1 {"reason":"wrong"}'));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByTestId("memory-purge"));
    d = await screen.findByRole("alertdialog");
    fireEvent.click(within(d).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(screen.getByTestId("memory-purge"));
    d = await screen.findByRole("alertdialog");
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "key leaked" } });
    fireEvent.click(within(d).getByRole("button", { name: "Purge" }));
    await waitFor(() => expect(s.calls).toContain('POST /brain/purge/m1 {"reason":"key leaked"}'));
    await waitFor(() => expect(purgeCards()).toHaveLength(1));
  });

  it("shows a deleted memory with its date and who deleted it", async () => {
    const s = server({ memory: { state: "trashed", trashedAt: NOW - 1e6, trashedByName: "Dana", endsAt: NOW + 1e9 } });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    await yes();
    const bar = await screen.findByTestId("memory-deleted");
    expect(bar).toHaveTextContent("Dana deleted it.");
    expect(bar).toHaveTextContent("Only Sam can restore it.");
    expect(screen.queryByTestId("memory-delete")).toBeNull();
    expect(screen.getByTestId("memory-purge")).toBeInTheDocument();
  });
});

describe("a project's memories and log", () => {
  const mount = (s: ReturnType<typeof server>, start: "memories" | "log" = "memories") => {
    const onBack = vi.fn();
    render(<ProjectMemoriesPage api={s.api} project={{ id: 3, name: "podium" }} start={start} onBack={onBack} onLocked={noop} />);
    return { onBack };
  };

  it("asks an Admin who is not a member, names the maintainers told, then lists the memories with the red line and no weight", async () => {
    const s = server();
    mount(s);
    const dialog = await screen.findByRole("alertdialog", { name: "Read podium's memories?" });
    expect(within(dialog).getByText(/Ed and Kim are told that you read its memories, and the words you search them for\./)).toBeInTheDocument();
    await yes();
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    expect(within(t).queryByRole("columnheader", { name: "Weight" })).toBeNull();
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Ed and Kim are told while you read, in the console and in their session, and a line stays in the project's record.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("podium: memories");
    expect(screen.getByText("You can read, delete and purge. Only a maintainer can add or edit.")).toBeInTheDocument();
    const sort = screen.getByLabelText("Sort by") as HTMLSelectElement;
    expect([...sort.options].map((o) => o.value)).toEqual(["changed:desc", "created:desc"]);
    fireEvent.change(sort, { target: { value: "created:desc" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("sort=created"));
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "user" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("type=user"));
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("pageSize=50"));
  });

  it("searches the project's memories only when asked, ranked and in no page, and says who sees the words (#1587)", async () => {
    const s = server();
    mount(s);
    await yes();
    await screen.findByRole("table", { name: "Memories of podium" });
    expect(screen.getByTestId("project-memories-search-hint")).toHaveTextContent("Ed and Kim see what you search for, in the console and in their session. It stays in the project's log and the Admin log.");
    // Typing asks for nothing; Search does, once, with the words and the type, and the table is the ranked one.
    const calls = s.calls.length;
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "  deploy   #ops " } });
    expect(s.calls).toHaveLength(calls);
    fireEvent.click(screen.getByTestId("project-memories-search-go"));
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    await waitFor(() => expect(within(t).getByText("release train")).toBeInTheDocument());
    expect(s.calls[s.calls.length - 1]).toBe("GET /brain/projects/3/memories?q=deploy%20%23ops&confirm=1");
    expect([...(screen.getByLabelText("Sort by") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["relevance:desc"]);
    expect(screen.queryByLabelText("Rows per page")).toBeNull();
    // A refusal is said where the search was made, and the last answer stays.
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "boom" } });
    fireEvent.click(screen.getByTestId("project-memories-search-go"));
    expect(await screen.findByTestId("project-memories-search-error")).toHaveTextContent("looks like it holds a secret");
    // Blank words are the list again.
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("project-memories-search-go"));
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("sort=changed"));
    expect(screen.getByLabelText("Rows per page")).toBeInTheDocument();
  });

  it("says that nobody is told of a search when no one else is on the project (#1587)", async () => {
    mount(server({ told: { names: [], more: 0 } }));
    await yes();
    await screen.findByRole("table", { name: "Memories of podium" });
    expect(screen.getByTestId("project-memories-search-hint")).toHaveTextContent("Nobody else is on this project to tell. It stays in the project's log and the Admin log.");
  });

  it("says a member's search tells nobody, and that the best matches are shown when there are more (#1587)", async () => {
    const s = server({ member: true });
    mount(s);
    await screen.findByRole("table", { name: "Memories of podium" });
    expect(screen.getByTestId("project-memories-search-hint")).toHaveTextContent("A search is in the project's memory log and the Admin log. Nobody is told.");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "many" } });
    fireEvent.click(screen.getByTestId("project-memories-search-go"));
    expect(await screen.findByTestId("project-memories-search-more")).toHaveTextContent("Showing the best matches");
    expect(screen.getByText("2.5")).toBeInTheDocument();
    expect(s.calls.every((c) => !c.includes("confirm=1"))).toBe(true);
  });

  it("says no maintainer was found to tell, and when there is no one else to tell", async () => {
    const s = server({ confirm: confirmBody({ who: { names: ["Ed"], more: 2 }, empty: true }) });
    mount(s);
    expect(await screen.findByText(/Ed and 2 more \(no maintainer, so its members and the other Admins\) are told that you read its memories, and the words you search them for\./)).toBeInTheDocument();
    cleanup();
    const alone = server({ confirm: confirmBody({ who: { names: [], more: 0 } }) });
    mount(alone);
    expect(await screen.findByText(/Nobody else is on this project to tell\. The Admin log still records it\./)).toBeInTheDocument();
  });

  it("reads as a maintainer when the Admin is a member: no question, no red line, the weight, and four sorts", async () => {
    const s = server({ member: true });
    mount(s);
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByTestId("read-banner")).toBeNull();
    expect(within(t).getByRole("columnheader", { name: "Weight" })).toBeInTheDocument();
    expect(within(t).getByText("4.3")).toBeInTheDocument();
    expect(screen.getByText(/You maintain these\. What you do is recorded in the memory log, and nobody gets a read notice\./)).toBeInTheDocument();
    expect([...(screen.getByLabelText("Sort by") as HTMLSelectElement).options].map((o) => o.value)).toEqual(["changed:desc", "created:desc", "used:desc", "weight:desc"]);
    expect(s.calls.every((c) => !c.includes("confirm=1"))).toBe(true);
  });

  it("pings the project's read every 15 seconds while its memories are open, unless the Admin is a member", async () => {
    const k = keepAliveTimers();
    const s = server();
    mount(s);
    await yes();
    await screen.findByRole("table", { name: "Memories of podium" });
    await k.fire();
    expect(s.calls).toContain('POST /brain/projects/3/reading {"what":"memories"}');
    cleanup();
    expect(k.open()).toBe(0);
    const m = server({ member: true });
    mount(m);
    await screen.findByRole("table", { name: "Memories of podium" });
    expect(k.open()).toBe(0);
    expect(m.calls.some((c) => c.startsWith("POST"))).toBe(false);
  });

  it("opens a memory of the project after its own confirmation, shows the log of it as a told read, and weight and last use to a member", async () => {
    const s = server();
    mount(s);
    await yes();
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_p1?" });
    expect(within(dialog).getByText(/Ed and Kim are told that you opened this memory\./)).toBeInTheDocument();
    await yes();
    expect(await screen.findByTestId("memory-body")).toBeInTheDocument();
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Reading podium's memories as an Admin who is not a member.");
    expect(screen.getByText("You are not a member, so you cannot add or edit.")).toBeInTheDocument();
    expect(screen.queryByText("Weight")).toBeNull();
    fireEvent.click(screen.getByTestId("memory-log-open"));
    expect(await screen.findByRole("alertdialog", { name: "Read this memory's log?" })).toBeInTheDocument();
    await yes();
    const log = await screen.findByRole("table", { name: "Log of this memory" });
    expect(within(log).getByText("claude, an agent")).toBeInTheDocument();
    expect(within(log).getByText("Opened")).toBeInTheDocument();
    expect(within(log).getByText("weird")).toBeInTheDocument();
    expect(within(log).getByText("Podium")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("/log?page=1&pageSize=50&confirm=1"));
    fireEvent.click(screen.getByRole("button", { name: "Stop reading" }));
    expect(await screen.findByRole("button", { name: "podium settings" }, { timeout: 100 }).catch(() => null)).toBeNull();
  });

  it("cancels the memory log's question, and reads a member's log and details with no question", async () => {
    const s = server();
    mount(s);
    await yes();
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    await yes();
    await screen.findByTestId("memory-body");
    fireEvent.click(screen.getByTestId("memory-log-open"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByTestId("memory-log-open")).toBeInTheDocument();
    cleanup();
    const m = server({ member: true });
    mount(m);
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    expect(await screen.findByTestId("memory-body")).toBeInTheDocument();
    expect(screen.getByText("You are a member, so this is a maintainer's view. It is logged, with no read notice.")).toBeInTheDocument();
    expect(await screen.findByRole("table", { name: "Log of this memory" })).toBeInTheDocument();
    expect(screen.getByText("4.3")).toBeInTheDocument();
    expect(screen.getByText("A maintainer changes a project memory in My memories.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop reading" })).toBeNull();
    // A member deletes as a maintainer: no reason is asked, and nobody is told.
    fireEvent.click(screen.getByTestId("memory-delete"));
    const d = await screen.findByRole("alertdialog", { name: "Delete feedback_api?" });
    expect(within(d).getByText(/This is a maintainer's act\. It is logged, and nobody gets a notice\./)).toBeInTheDocument();
    expect(within(d).queryByLabelText("Reason")).toBeNull();
    fireEvent.click(within(d).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(m.calls).toContain("DELETE /brain/memories/p1 {}"));
  });

  it("shows a refusal of a member's delete in the dialog, which has no reason box to put it in", async () => {
    const m = server({ member: true, refuse: [500, "that did not work"] });
    mount(m);
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    await screen.findByTestId("memory-body");
    fireEvent.click(screen.getByTestId("memory-delete"));
    fireEvent.click(await screen.findByTestId("remove-memory-yes"));
    expect(await screen.findByText("that did not work")).toBeInTheDocument();
  });

  it("deletes and purges from the list as an Admin who is not a member, told to the maintainers, and a member's delete asks for no reason", async () => {
    const s = server();
    mount(s);
    await yes();
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    fireEvent.click(within(t.querySelectorAll("tr")[1]! as HTMLElement).getByRole("menuitem", { name: "Delete…" }));
    const d = await screen.findByRole("alertdialog", { name: "Delete feedback_p1?" });
    expect(within(d).getByText(/A maintainer can restore it\. Podium never deletes a file on a person's machine\. Ed and Kim are told, with your name and your reason\./)).toBeInTheDocument();
    fireEvent.change(within(d).getByLabelText("Reason"), { target: { value: "obsolete" } });
    fireEvent.click(within(d).getByRole("button", { name: "Delete and tell them" }));
    await waitFor(() => expect(s.calls).toContain('DELETE /brain/memories/p1 {"reason":"obsolete"}'));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    fireEvent.click(within(t.querySelectorAll("tr")[1]! as HTMLElement).getByRole("menuitem", { name: "Purge: exposed secret…" }));
    const p = await screen.findByRole("alertdialog");
    fireEvent.change(within(p).getByLabelText("Reason"), { target: { value: "key" } });
    fireEvent.click(within(p).getByRole("button", { name: "Purge" }));
    await waitFor(() => expect(s.calls).toContain('POST /brain/purge/p1 {"reason":"key"}'));
    await waitFor(() => expect(purgeCards()).toHaveLength(1));
    cleanup();
    const mem = server({ member: true });
    mount(mem);
    const t2 = await screen.findByRole("table", { name: "Memories of podium" });
    fireEvent.click(within(t2.querySelectorAll("tr")[1]! as HTMLElement).getByRole("menuitem", { name: "Delete…" }));
    const d2 = await screen.findByRole("alertdialog");
    expect(within(d2).queryByLabelText("Reason")).toBeNull();
    fireEvent.click(within(d2).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(mem.calls).toContain("DELETE /brain/memories/p1 {}"));
  });

  it("says when a project has no memory or none of a type, and when it cannot read", async () => {
    const empty = server();
    const api = (async (m: Verb, p: string, b?: unknown) => {
      const r = (await empty.api(m, p, b)) as Record<string, unknown>;
      return p.startsWith("/brain/projects/3/memories") ? { ...r, total: 0, rows: [] } : r;
    }) as unknown as AdminApi;
    render(<ProjectMemoriesPage api={api} project={{ id: 3, name: "podium" }} start="memories" onBack={noop} onLocked={noop} />);
    await yes();
    expect(await screen.findByText("No memories yet")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "user" } });
    expect(await screen.findByText("No memory matches")).toBeInTheDocument();
    cleanup();
    const bad = (async () => {
      throw new AdminError(404, "No such project");
    }) as unknown as AdminApi;
    const { onBack } = (() => {
      const onBack2 = vi.fn();
      render(<ProjectMemoriesPage api={bad} project={{ id: 3, name: "podium" }} start="memories" onBack={onBack2} onLocked={noop} />);
      return { onBack: onBack2 };
    })();
    expect(await screen.findByTestId("read-error")).toHaveTextContent("No such project");
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("reads the project's log after a yes: when, agent, act and memory, never text, with the red line, and stops reading", async () => {
    const k = keepAliveTimers();
    const s = server();
    const { onBack } = mount(s, "log");
    const dialog = await screen.findByRole("alertdialog", { name: "Read podium's log?" });
    expect(within(dialog).getByText(/Ed and Kim are told that you read its memory log\./)).toBeInTheDocument();
    await yes();
    const t = await screen.findByRole("table", { name: "Log of podium" });
    expect(within(t).getByText("claude")).toBeInTheDocument();
    expect(within(t).getByText("p1")).toBeInTheDocument();
    expect(within(t).getByText("4 memories")).toBeInTheDocument();
    // An Admin who is not a member sees that a search was made and not what for (#1587).
    expect(within(t).getByText("2 memories")).toBeInTheDocument();
    expect(within(t).queryByText(/deploy keys/)).toBeNull();
    expect(within(t).getByText("Loaded a session with")).toBeInTheDocument();
    expect(within(t).getAllByText("In the console").length).toBeGreaterThan(0);
    expect(within(t).getByText("Podium")).toBeInTheDocument();
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Reading podium's memory log as an Admin who is not a member.");
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(s.calls[s.calls.length - 1]).toContain("/log?page=1&pageSize=50&confirm=1"));
    await k.fire();
    expect(s.calls).toContain('POST /brain/projects/3/reading {"what":"log"}');
    fireEvent.click(screen.getByRole("button", { name: "Stop reading" }));
    expect(onBack).toHaveBeenCalled();
  });

  it("reads a member's log with no question and no red line, and opens it from the memories", async () => {
    const k = keepAliveTimers();
    const s = server({ member: true });
    mount(s, "log");
    const log = await screen.findByRole("table", { name: "Log of podium" });
    // A member Admin acts as a maintainer and reads the words of a search.
    expect(within(log).getByText("“deploy keys”: 2 memories")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByTestId("read-banner")).toBeNull();
    await k.fire();
    expect(s.calls.some((c) => c.startsWith("POST"))).toBe(false);
    cleanup();
    const t = server({ member: true });
    mount(t);
    await screen.findByRole("table", { name: "Memories of podium" });
    fireEvent.click(screen.getByTestId("project-memories-log"));
    expect(await screen.findByRole("table", { name: "Log of podium" })).toBeInTheDocument();
    cleanup();
    const e = server({ member: true });
    const api = (async (m: Verb, p: string, b?: unknown) => {
      const r = (await e.api(m, p, b)) as Record<string, unknown>;
      return p.startsWith("/brain/projects/3/log") ? { ...r, total: 0, entries: [] } : r;
    }) as unknown as AdminApi;
    render(<ProjectMemoriesPage api={api} project={{ id: 3, name: "podium" }} start="log" onBack={noop} onLocked={noop} />);
    expect(await screen.findByText("Nothing logged yet")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("project-memories-back"));
  });
});

describe("Memory settings", () => {
  const settings = (over: Record<string, unknown> = {}) => ({
    ok: true, on: false, weights: { use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 },
    limits: { body: 10000, resources: 10, resource: 8000, name: 120, description: 300, tags: 10, perPerson: 5000, perProject: 20000, openRequestsPerPerson: 100, versionsPerMemory: 100, flagsToHide: 3, trashDays: 30, tombstoneDays: 180 },
    ranges: Object.fromEntries(Object.entries({ body: 100000, resources: 100, resource: 80000, name: 1200, description: 3000, tags: 100, perPerson: 50000, perProject: 200000, openRequestsPerPerson: 1000, versionsPerMemory: 1000, flagsToHide: 20, trashDays: 300, tombstoneDays: 1800 }).map(([k, max]) => [k, { min: 1, max }])), ...over,
  });
  function settingsServer(over: Record<string, unknown> = {}, failPut?: AdminError) {
    const calls: string[] = [];
    let state: ReturnType<typeof settings> & { weights: Record<string, number> | null } = settings(over);
    const api = (async (method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
      if (path === "/brain/settings" && method === "GET") return state;
      if (failPut && method === "PUT") throw failPut;
      if (path === "/brain/settings") {
        const b = body as { weights?: Record<string, number>; limits?: Record<string, number> };
        state = { ...state, weights: { ...(state.weights ?? {}), ...b.weights }, limits: { ...state.limits, ...b.limits } };
        return { ok: true, weights: state.weights, more: b.weights?.halfLifeDays !== undefined, limits: state.limits };
      }
      if (path === "/settings") {
        state = { ...state, on: (body as { features: { brain: boolean } }).features.brain };
        return { ok: true };
      }
      throw new Error(`unhandled ${method} ${path}`);
    }) as unknown as AdminApi;
    return { api, calls };
  }

  it("shows the weights, the limits with the range each takes, the retention and the fixed values", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    expect(await screen.findByLabelText("A use")).toHaveValue(1);
    expect(screen.getByLabelText("Weight half-life, in days")).toHaveValue(90);
    const body = screen.getByLabelText("Longest memory text, in characters");
    expect(body).toHaveValue(10000);
    expect(body).toHaveAttribute("min", "1");
    expect(body).toHaveAttribute("max", "100000");
    expect(screen.getByText("A save of a longer text is refused. From 1 to 100,000.")).toBeInTheDocument();
    // The range is the server's: the retention days have their own top.
    expect(screen.getByLabelText("Days a deleted memory can be restored")).toHaveAttribute("max", "300");
    expect(screen.getByLabelText("Days the record of a purged memory is kept")).toHaveAttribute("max", "1800");
    expect(screen.getByLabelText("Days a deleted memory can be restored")).toHaveValue(30);
    expect(screen.getByLabelText("Days the record of a purged memory is kept")).toHaveValue(180);
    expect(screen.queryByText(/not available yet/)).toBeNull();
    expect(screen.getByText("About 25 KB of summaries")).toBeInTheDocument();
    // A weight has no top, so it has no range.
    expect(screen.getByLabelText("A use")).not.toHaveAttribute("max");
  });

  it("lists the thirteenth limit, how many different people flag a project memory before it is hidden, from 1 to 20 (#1404)", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const box = await screen.findByLabelText("Different people who flag a project memory before it is hidden");
    expect(box).toHaveValue(3);
    expect(box).toHaveAttribute("min", "1");
    expect(box).toHaveAttribute("max", "20");
    expect(screen.getByText(/One person flagging twice counts once\. From 1 to 20\./)).toBeInTheDocument();
    // The twelve other limits and the retention keep their place: a limit has a range, so thirteen boxes have a top.
    expect(screen.getAllByRole("spinbutton").filter((b) => b.hasAttribute("max"))).toHaveLength(13);
    fireEvent.change(box, { target: { value: "25" } });
    fireEvent.blur(box);
    expect(await screen.findByText(/Enter a whole number from 1 to 20\./)).toBeInTheDocument();
  });

  it("saves a limit under limits when its box is left or on Enter, and reads it back", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const body = await screen.findByLabelText("Longest memory text, in characters");
    fireEvent.change(body, { target: { value: "20000" } });
    fireEvent.blur(body);
    await waitFor(() => expect(s.calls).toContain('PUT /brain/settings {"limits":{"body":20000}}'));
    const days = screen.getByLabelText("Days a deleted memory can be restored");
    fireEvent.change(days, { target: { value: "60" } });
    fireEvent.keyDown(days, { key: "Enter" });
    await waitFor(() => expect(s.calls).toContain('PUT /brain/settings {"limits":{"trashDays":60}}'));
    await waitFor(() => expect(s.calls.filter((c) => c === "GET /brain/settings").length).toBe(3));
    expect(screen.getByLabelText("Longest memory text, in characters")).toHaveValue(20000);
    expect(screen.queryByText(/still being faded/)).toBeNull();
  });

  it("says a saved change out loud, once for a limit and once for a weight", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const say = await screen.findByTestId("saved-say");
    expect(say).toHaveAttribute("aria-live", "polite");
    expect(say).toHaveTextContent("");
    fireEvent.change(screen.getByLabelText("Tags on one memory"), { target: { value: "20" } });
    fireEvent.blur(screen.getByLabelText("Tags on one memory"));
    await waitFor(() => expect(screen.getByTestId("saved-say")).toHaveTextContent("Saved."));
    fireEvent.change(screen.getByLabelText("A use"), { target: { value: "2" } });
    fireEvent.blur(screen.getByLabelText("A use"));
    await waitFor(() => expect(s.calls).toContain('PUT /brain/settings {"weights":{"use":2}}'));
    await waitFor(() => expect(screen.getByTestId("saved-say")).toHaveTextContent("Saved."));
  });

  it("sends one change when Enter is pressed and the box is then left", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const tags = await screen.findByLabelText("Tags on one memory");
    fireEvent.change(tags, { target: { value: "20" } });
    fireEvent.keyDown(tags, { key: "Enter" });
    fireEvent.blur(tags);
    await waitFor(() => expect(s.calls.filter((c) => c.startsWith("PUT")).length).toBe(1));
    await waitFor(() => expect(screen.getByTestId("saved-say")).toHaveTextContent("Saved."));
    expect(s.calls.filter((c) => c.startsWith("PUT")).length).toBe(1);
  });

  it("checks a limit against its range before it asks the server, and says it in the mockup's words", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const sentence = "Enter a whole number from 1 to 100. Nothing was saved. The saved value, 10, still applies.";
    const tags = await screen.findByLabelText("Tags on one memory");
    for (const bad of ["101", "0", "", "1.5", "-3", "x"]) {
      fireEvent.change(tags, { target: { value: bad } });
      fireEvent.blur(tags);
      expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    }
    expect(tags).toHaveAttribute("aria-invalid", "true");
    expect(tags).toHaveAttribute("aria-describedby", "set-tags-e");
    expect(s.calls.some((c) => c.startsWith("PUT"))).toBe(false);
  });

  it("says the same sentence when the server refuses a limit, and keeps the box's saved value", async () => {
    const s = settingsServer({}, new AdminError(400, "body must be a whole number from 1 to 100000"));
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const body = await screen.findByLabelText("Longest memory text, in characters");
    fireEvent.change(body, { target: { value: "50000" } });
    fireEvent.blur(body);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Enter a whole number from 1 to 100,000. Nothing was saved. The saved value, 10,000, still applies.");
    expect(alert).not.toHaveTextContent("body must");
    expect(s.calls.filter((c) => c.startsWith("PUT")).length).toBe(1);
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("falls back to a whole-number check and the server's words for a limit the server gave no range for", async () => {
    const s = settingsServer({ ranges: undefined }, new AdminError(500, "the save failed"));
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const tags = await screen.findByLabelText("Tags on one memory");
    expect(tags).not.toHaveAttribute("max");
    fireEvent.change(tags, { target: { value: "1.5" } });
    fireEvent.blur(tags);
    expect(await screen.findByText("Tags on one memory is a whole number.")).toBeInTheDocument();
    fireEvent.change(tags, { target: { value: "20" } });
    fireEvent.blur(tags);
    expect(await screen.findByText("the save failed")).toBeInTheDocument();
  });

  it("saves a weight when its box is left or on Enter, says a half-life change goes on in the background, and refuses a word", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const use = await screen.findByLabelText("A use");
    fireEvent.change(use, { target: { value: "2" } });
    fireEvent.blur(use);
    await waitFor(() => expect(s.calls).toContain('PUT /brain/settings {"weights":{"use":2}}'));
    const half = screen.getByLabelText("Weight half-life, in days");
    fireEvent.change(half, { target: { value: "45" } });
    fireEvent.keyDown(half, { key: "Enter" });
    await waitFor(() => expect(s.calls).toContain('PUT /brain/settings {"weights":{"halfLifeDays":45}}'));
    expect(await screen.findByText(/still being faded to the new half-life/)).toBeInTheDocument();
    const up = screen.getByLabelText("An upvote");
    // A number box gives nothing for a word, and nothing is sent for it.
    fireEvent.change(up, { target: { value: "x" } });
    fireEvent.blur(up);
    expect(await screen.findByRole("alert")).toHaveTextContent("An upvote is a whole number.");
    fireEvent.change(up, { target: { value: "3" } });
    fireEvent.blur(up);
    expect(s.calls.filter((c) => c.startsWith("PUT")).length).toBe(2);
  });

  it("says why a weight was refused, in the server's words, under its box", async () => {
    const s = settingsServer({}, new AdminError(400, "What a use adds must be a whole number from 0 to 10."));
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const use = await screen.findByLabelText("A use");
    fireEvent.change(use, { target: { value: "50" } });
    fireEvent.blur(use);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("What a use adds must be a whole number from 0 to 10.");
    expect(use).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(use, { target: { value: "5" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("locks Admin when a weight is saved after the session ended", async () => {
    const onLocked = vi.fn();
    const s = settingsServer({}, new AdminError(401, "locked"));
    render(<MemorySettingsTab api={s.api} onLocked={onLocked} />);
    const use = await screen.findByLabelText("A use");
    fireEvent.change(use, { target: { value: "5" } });
    fireEvent.blur(use);
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("asks before the Brain switch changes, in both directions, and changes it only on a yes", async () => {
    const s = settingsServer();
    render(<MemorySettingsTab api={s.api} onLocked={noop} />);
    const sw = await screen.findByTestId("brain-switch");
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    const on = await screen.findByRole("alertdialog", { name: "Turn the brain on?" });
    expect(on).toHaveTextContent("No agent keeps or finds a memory until its person turns a mode on in My reporters.");
    expect(on).not.toHaveTextContent(/sign in/i);
    fireEvent.click(within(on).getByRole("button", { name: "Cancel" }));
    expect(s.calls.some((c) => c.startsWith("PUT /settings"))).toBe(false);
    fireEvent.click(sw);
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Turn the brain on?" })).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(s.calls).toContain('PUT /settings {"features":{"brain":true}}'));
    await waitFor(() => expect(screen.getByTestId("brain-switch")).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(screen.getByTestId("brain-switch"));
    const off = await screen.findByRole("alertdialog", { name: "Turn the brain off?" });
    expect(off).toHaveTextContent("Every agent call and every sync stops at once. Stored memories are kept, and you can still read, delete and purge them here.");
    fireEvent.click(within(off).getByRole("button", { name: "Turn off" }));
    await waitFor(() => expect(s.calls).toContain('PUT /settings {"features":{"brain":false}}'));
  });

  it("says when the switch could not change, when the weights are not kept, and when it cannot read", async () => {
    const s = settingsServer({ weights: null });
    const api = (async (m: Verb, p: string, b?: unknown) => {
      if (p === "/settings") throw new AdminError(500, "the flag did not change");
      return s.api(m, p, b);
    }) as unknown as AdminApi;
    render(<MemorySettingsTab api={api} onLocked={noop} />);
    expect(await screen.findByText("The weights are not available")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("brain-switch"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("the flag did not change")).toBeInTheDocument();
    cleanup();
    const bad = (async () => {
      throw new AdminError(500, "down");
    }) as unknown as AdminApi;
    render(<MemorySettingsTab api={bad} onLocked={noop} />);
    expect(await screen.findByText(/Could not load the memory settings \(down\)/)).toBeInTheDocument();
    cleanup();
    const locked = (async (m: Verb, p: string, b?: unknown) => {
      if (p === "/settings") throw new AdminError(401, "locked");
      return s.api(m, p, b);
    }) as unknown as AdminApi;
    const onLocked = vi.fn();
    render(<MemorySettingsTab api={locked} onLocked={onLocked} />);
    fireEvent.click(await screen.findByTestId("brain-switch"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });
});

describe("why a memory was flagged (#1586)", () => {
  const WHY = [
    { personId: 8, person: "Lee Tran", at: NOW - 9e7, reason: "wrong" },
    { personId: 9, person: "Mara Quist", at: NOW - 8e7, reason: "<b>The key moved to pnpm-lock.yaml.</b>" },
    { personId: 6, person: "Ines Duarte", at: NOW - 7e7, reason: null },
    { personId: 5, person: "Kai Moreno", at: NOW - 6e7, reason: "unsafe" },
  ];
  const mountProject = (s: ReturnType<typeof server>) => render(<ProjectMemoriesPage api={s.api} project={{ id: 3, name: "podium" }} start="memories" onBack={vi.fn()} onLocked={noop} />);

  it("says in the confirmation of a flagged project memory that the reason is part of the read, and in the red line too", async () => {
    const s = server({ confirm: confirmBody({ who: { names: ["Ed", "Kim"], more: 0 }, flagReason: true }), flaggedBy: WHY });
    mountProject(s);
    await yes();
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_p1?" });
    expect(within(dialog).getByText(/Ed and Kim are told that you opened this memory, including why it was flagged\./)).toBeInTheDocument();
    await yes();
    expect(await screen.findByTestId("read-banner")).toHaveTextContent("Reading “feedback_api” in podium as an Admin who is not a member, including why it was flagged. You cannot add or edit.");
  });

  it("draws the Why it was flagged section: each flagger and time, the reason as text, No reason given. muted, and Unsafe for a vote", async () => {
    const s = server({ confirm: confirmBody({ who: { names: ["Ed", "Kim"], more: 0 }, flagReason: true }), flaggedBy: WHY });
    mountProject(s);
    await yes();
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    await yes();
    const section = await screen.findByRole("region", { name: "Why it was flagged" });
    expect(within(section).getByText("Maintainers and Admins who read this memory see it. Members see only the count. You cannot clear a flag.")).toBeInTheDocument();
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent(/^Lee Tran[A-Z][a-z]{2} \d+, \d+:\d\d [AP]MWrong$/);
    // A text from an agent is a text node, never markup.
    expect(rows[1]).toHaveTextContent("<b>The key moved to pnpm-lock.yaml.</b>");
    expect(rows[1].querySelector("p b")).toBeNull();
    expect(within(rows[2]).getByText("No reason given.")).toHaveClass("hint");
    expect(rows[3]).toHaveTextContent(/Kai Moreno.*Unsafe$/);
    expect(within(section).queryByRole("button")).toBeNull();
  });

  it("draws no section for a memory nobody flagged, and keeps today's confirmation words", async () => {
    const s = server();
    mountProject(s);
    await yes();
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_p1?" });
    expect(dialog).not.toHaveTextContent("including why it was flagged");
    await yes();
    await screen.findByTestId("memory-body");
    expect(screen.queryByRole("region", { name: "Why it was flagged" })).toBeNull();
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Reading podium's memories as an Admin who is not a member.");
  });

  it("reads as a maintainer when the Admin is a member: no question, no red line, and the section says it is logged and nobody is told", async () => {
    const s = server({ member: true, flaggedBy: WHY });
    mountProject(s);
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    const section = await screen.findByRole("region", { name: "Why it was flagged" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByTestId("read-banner")).toBeNull();
    expect(within(section).getByText("You read this as a maintainer. It is logged, and nobody is told. Clearing the flag keeps each one in the project's log.")).toBeInTheDocument();
    expect(within(section).getAllByRole("listitem")).toHaveLength(4);
  });

  it("names the owner in the confirmation of a flagged personal memory", async () => {
    const s = server({ confirm: confirmBody({ flagReason: true }), flaggedBy: [WHY[1]!] });
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_m1?" });
    expect(dialog).toHaveTextContent("Sam is told that you opened it, including why it was flagged. The Admin log records it, never the text.");
    await yes();
    expect(await screen.findByTestId("read-banner")).toHaveTextContent("Reading Sam's memories as an Admin, including why it was flagged.");
    expect(within(await screen.findByRole("region", { name: "Why it was flagged" })).getByText("Only the owner reads this. An Admin who opens the memory reads it too, and the owner is told. You cannot clear a flag.")).toBeInTheDocument();
  });

  it("keeps the three dots of a reason the server already cut for the tip (#1586)", async () => {
    const cut = `${"x".repeat(160)}…`;
    const s = server({ member: true, listRow: { state: "flagged", flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW, reason: cut }] } });
    render(<ProjectMemoriesPage api={s.api} project={{ id: 3, name: "podium" }} start="memories" onBack={vi.fn()} onLocked={noop} />);
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    const text = within(t).getByRole("tooltip", { hidden: true }).textContent ?? "";
    expect(text).toContain(`: ${cut} `);
    expect(text).not.toContain("…… ");
    expect(text).not.toContain(`${"x".repeat(160)}. `);
  });

  it("gives a member Admin's Flagged badge the cut reason in a tip, and a non-member Admin the plain badge", async () => {
    const long = "x".repeat(200);
    const flagged = { state: "flagged" as const, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW, reason: long }, { personId: 9, person: "Mara Quist", at: NOW, reason: null }] };
    const s = server({ member: true, listRow: flagged });
    mountProject(s);
    const t = await screen.findByRole("table", { name: "Memories of podium" });
    const tip = within(t).getByText("2 Flagged");
    expect(tip.closest(".tip")).toHaveClass("tt");
    const box = within(t).getByRole("tooltip", { hidden: true });
    expect(box.textContent).toMatch(/Lee Tran, [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M: x{160}…/);
    expect(box).not.toHaveTextContent("x".repeat(161));
    expect(box).toHaveTextContent("Mara Quist");
    expect(box).toHaveTextContent("No reason given.");
    expect(box).toHaveTextContent("Open the memory for the full reason.");
    cleanup();
    const plain = server({ listRow: { state: "flagged" } });
    mountProject(plain);
    await yes();
    const t2 = await screen.findByRole("table", { name: "Memories of podium" });
    expect(within(t2).getByText("Flagged")).toBeInTheDocument();
    expect(within(t2).queryByRole("tooltip", { hidden: true })).toBeNull();
  });
});

describe("a memory's text as Markdown, and the names it links to (#1850)", () => {
  const L = "aaaaaaaa-0000-4000-8000-000000000001";
  const G = "aaaaaaaa-0000-4000-8000-000000000002";
  const also = [{ scope: "project" as const, whose: "garden-api", who: { names: ["Ed", "Kim"], more: 0 }, console: "Dana (an Admin, not a member) saw the name of a memory of garden-api.", reporter: "Dana (an Admin, not a member) saw the name of a memory of garden-api.", sessions: 0, empty: false, noSession: true }];
  const open = async (o: Opts) => {
    const s = server(o);
    render(<PeopleMemoriesTab api={s.api} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    return s;
  };

  it("draws the text and a resource as Markdown, with the linked memory's name as plain text", async () => {
    await open({
      memory: { body: `**Only** when green. See [[id:${L}]] and [[id:${G}]].\n\n<script>x</script>`, resources: [{ id: "r1", name: "steps", description: "", content: "1. one\n2. two" }] },
      linkNames: { [L]: "release checklist" },
    });
    await yes();
    const body = await screen.findByTestId("memory-body");
    expect(within(body).getByText("Only").tagName).toBe("STRONG");
    expect(body).toHaveTextContent("See release checklist and a memory that was deleted.");
    expect(body).toHaveTextContent("<script>x</script>");
    expect(body.querySelector("script, button")).toBeNull();
    expect(screen.getByText("one").tagName).toBe("LI");
  });

  it("says in the dialog who else is told, in one sentence and both notices, and names them in the red line", async () => {
    const t = keepAliveTimers();
    const s = await open({ confirmMemory: { ...confirmBody(), also }, alsoTold: [{ scope: "project", id: 9, whose: "garden-api", names: ["Ed", "Kim"], more: 0 }] });
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_m1?" });
    expect(dialog).toHaveTextContent("It links to a memory of garden-api, so Ed and Kim are told that you saw its name.");
    expect(within(dialog).getByTestId("read-confirm-see")).toHaveTextContent("saw the name of a memory of garden-api.");
    expect(within(dialog).getByTestId("read-confirm-yes")).toHaveTextContent("Open and tell them");
    await yes();
    await screen.findByTestId("memory-body");
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Ed and Kim are told you saw the name of a memory of garden-api.");
    await t.fire();
    expect(s.calls).toContain('POST /brain/projects/9/reading {"what":"memory-name"}');
  });

  it("asks a member Admin only about the other people, and shows the red line for them alone", async () => {
    const quiet = { ...confirmBody({ who: { names: [], more: 0 } }), quiet: true, also: [{ ...also[0]!, scope: "person" as const, whose: "Priya", who: { names: ["Priya"], more: 0 }, console: "Dana (an Admin) saw the name of one of your memories." }] };
    const t = keepAliveTimers();
    const s = server({ member: true, confirmMemory: quiet, alsoTold: [{ scope: "person", id: 12, whose: "Priya", names: ["Priya"], more: 0 }] });
    render(<ProjectMemoriesPage api={s.api} project={{ id: 3, name: "podium" }} start="memories" onBack={noop} onLocked={noop} />);
    fireEvent.click(await screen.findByTestId("memory-open-p1"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("You read podium's memory as a maintainer. It links to a memory of Priya's, so Priya is told that you saw its name.");
    expect(within(dialog).getByTestId("read-confirm-yes")).toHaveTextContent("Open and tell Priya");
    await yes();
    await screen.findByTestId("memory-body");
    expect(screen.getByTestId("read-banner")).toHaveTextContent("Priya is told you saw the name of one of their memories.");
    await t.fire();
    expect(s.calls).toContain('POST /brain/people/12/reading {"what":"name"}');
    expect(s.calls.some((c) => c.startsWith("POST /brain/projects/3/reading"))).toBe(false);
  });
});

describe("a linked project with nobody to tell, and a ping that fails (#1850)", () => {
  const none = { scope: "project" as const, whose: "shop", who: { names: [], more: 0 }, console: "c", reporter: "r", sessions: 0, empty: true, noSession: false };

  it("says nobody else is there to tell, in the dialog and not in the red line, and pings every other one when one fails", async () => {
    const t = keepAliveTimers();
    const s = server({ confirmMemory: { ...confirmBody(), also: [none] }, alsoTold: [{ scope: "project", id: 9, whose: "shop", names: [], more: 0 }, { scope: "person", id: 12, whose: "Priya", names: ["Priya"], more: 0 }] });
    const failing: AdminApi = ((m: Verb, path: string, body?: unknown, o?: never) => (path === "/brain/projects/9/reading" ? Promise.reject(new Error("gone")) : (s.api as (...a: unknown[]) => Promise<unknown>)(m, path, body, o))) as AdminApi;
    render(<PeopleMemoriesTab api={failing} onLocked={noop} />);
    await readSam();
    fireEvent.click(screen.getByTestId("memory-open-m1"));
    const dialog = await screen.findByRole("alertdialog", { name: "Open feedback_m1?" });
    expect(dialog).toHaveTextContent("It links to a memory of shop. Nobody else is on that project to tell.");
    await yes();
    await screen.findByTestId("memory-body");
    expect(screen.getByTestId("read-banner")).not.toHaveTextContent("a memory of shop");
    await t.fire();
    await waitFor(() => expect(s.calls).toContain('POST /brain/people/12/reading {"what":"name"}'));
  });
});
