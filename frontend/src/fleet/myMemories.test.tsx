// My memories (#1402, mockup/podium-my-memories.html): the address of each view, the overview, a project's list with its filters, search and pager, a memory's page (its text as text, the red notice of an Admin's read, an edit
// from the version seen, a stale one, vote, check, pin, move, delete and restore), Recently deleted, the person's own log, and the Project log a maintainer who is not an Admin reads. Nothing asks on a timer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { hashOf, viewOf, agoOf, daysLeft } from "./memoriesView";
import { resetNoticeBoard, useNotices, useStatusLine } from "./components/noticeStore";
import { RespondError, type MemoriesApi, type MemoryDetail, type MemoryListRow, type MemoryOverview, type ProjectRecordLine } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };
const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "podium", maintainer: true, personal: 2, shared: 1 }, { id: 5, name: "shop", maintainer: false, personal: 0, shared: 0 }], global: 1, trash: 1 };
const row = (over: Partial<MemoryListRow> = {}): MemoryListRow => ({
  id: "11111111-1111-1111-1111-111111111111", kind: "personal", projectId: 3, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", tags: ["style"], pinned: false, updatedAt: NOW - 2 * DAY, lastUsed: null, checkedAt: null, weight: 2.5, writtenByName: "worker", ...over,
});
const detail = (over: Partial<MemoryDetail["memory"]> = {}, rest: Partial<MemoryDetail> = {}): MemoryDetail => ({
  ok: true,
  memory: {
    id: "11111111-1111-1111-1111-111111111111", kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.\n\n<b>never markup</b>", tags: ["style"], pinned: false,
    version: "v1", createdAt: NOW - 5 * DAY, updatedAt: NOW - 2 * DAY, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [{ id: "r1", name: "notes", description: "more", content: "resource text" }], references: [{ kind: "path", value: "server/src/x.ts" }], weight: 2.5, ...over,
  },
  links: [{ id: "e1", kind: "related", direction: "to", memoryId: "22222222-2222-2222-2222-222222222222", name: "Other", description: "About other" }],
  versions: [{ id: "v1", t: NOW - 5 * DAY, authorKind: "agent", authorName: "worker", current: true }],
  votes: { mine: null, events: 0, uses: 1 },
  adminReading: [],
  flags: 0,
  flagsToHide: 3,
  ...rest,
});

function fakeApi(over: Partial<Record<keyof MemoriesApi, unknown>> = {}): MemoriesApi {
  const ok = (v: unknown) => vi.fn(async () => v);
  return {
    overview: ok(OVERVIEW),
    list: vi.fn(async () => ({ ok: true, total: 2, page: 1, pageSize: 50, sort: "changed", rows: [row({ pinned: true }), row({ id: "33333333-3333-3333-3333-333333333333", kind: "project", name: "Shared deploy", state: "flagged", lastUsed: NOW - DAY })] })),
    search: vi.fn(async () => ({ ok: true, more: false, cursor: null, rows: [row({ name: "Found one" }), row({ id: "44444444-4444-4444-4444-444444444444", projectId: 5, name: "Other project" })] })),
    trash: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 50, sort: "trashed", rows: [row({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", endsAt: NOW + 29 * DAY })] })),
    get: ok(detail()),
    version: ok({ ok: true, version: { id: "v1", t: NOW, authorName: "worker", name: "Prefer tabs", description: "", body: "old text", tags: [] } }),
    edit: ok({ ok: true, id: "x", version: "v2", changed: true }),
    remove: ok({ ok: true, id: "x", trashedAt: NOW, endsAt: NOW + 30 * DAY }),
    restore: ok({ ok: true, id: "x", state: "active" }),
    checked: ok({ ok: true, checkedAt: NOW }),
    pin: ok({ ok: true, pinned: true }),
    move: ok({ ok: true, projectId: 5 }),
    vote: ok({ ok: true }),
    withdrawVote: ok({ ok: true }),
    log: vi.fn(async () => ({ ok: true, total: 2, page: 1, pageSize: 25, entries: [{ seq: 2, t: NOW, act: "change", memoryId: "11111111-1111-1111-1111-111111111111", personId: 4, agentName: null }, { seq: 1, t: NOW - DAY, act: "create", memoryId: null, personId: null, agentName: "worker" }] })),
    projects: ok({ projects: [] }),
    ...over,
  } as unknown as MemoriesApi;
}

const access = () => ({ record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "podium", total: 0, page: 1, pageSize: 25, rows: [] as ProjectRecordLine[], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) });

function show(hash: string, api: MemoriesApi = fakeApi(), me: RespondMe | null = ME, extra: { rev?: number; accessApi?: ReturnType<typeof access>; brainOn?: boolean } = {}) {
  window.location.hash = hash;
  const accessApi = extra.accessApi ?? access();
  const ui = (rev: number) => <MyMemoriesPage me={me} brainOn={extra.brainOn ?? true} api={api} access={accessApi} rev={rev} accessRev={0} now={NOW} />;
  const r = render(ui(extra.rev ?? 0));
  return { api, accessApi, rerender: (rev: number) => r.rerender(ui(rev)) };
}

/** The lower-right notices, drawn where a test can read them. */
function Notices() {
  const status = useStatusLine();
  return (
    <div data-testid="notices">
      {status && <p role="status">{status}</p>}
      {useNotices().map((n) => (
        <div key={n.key}>
          {n.body}
          {n.actions}
        </div>
      ))}
    </div>
  );
}

beforeEach(() => {
  window.location.hash = "";
  resetNoticeBoard();
});
afterEach(() => cleanup());

describe("the address of each view", () => {
  it("round-trips every view and reads anything else as the overview", () => {
    const views = [{ view: "overview" }, { view: "global" }, { view: "trash" }, { view: "log" }, { view: "project", id: 3 }, { view: "projectLog", id: 3 }, { view: "memory", id: "11111111-1111-1111-1111-111111111111" }] as const;
    for (const v of views) expect(viewOf(hashOf(v))).toEqual(v);
    expect(viewOf("#/me/memories/project/x")).toEqual({ view: "overview" });
    expect(viewOf("#/me/memories/memory/%3Cscript%3E")).toEqual({ view: "overview" });
    expect(viewOf("#/board")).toEqual({ view: "overview" });
  });
  it("says how long ago and how long is left", () => {
    expect(agoOf(null, NOW)).toBe("never");
    expect(agoOf(NOW, NOW)).toBe("today");
    expect(agoOf(NOW - DAY, NOW)).toBe("yesterday");
    expect(agoOf(NOW - 3 * DAY, NOW)).toBe("3 days ago");
    expect(daysLeft(NOW + DAY, NOW)).toBe("1 day");
    expect(daysLeft(NOW + 29 * DAY - 1, NOW)).toBe("29 days");
  });
});

describe("headings", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  it("has exactly one h1 on every view and state", async () => {
    const views: [string, RespondMe | null, MemoriesApi?][] = [
      ["#/me/memories", ME],
      ["#/me/memories/project/3", ME],
      ["#/me/memories/project/99", ME],
      ["#/me/memories/global", ME],
      ["#/me/memories/trash", ME],
      ["#/me/memories/log", ME],
      ["#/me/memories/project/3/log", ME],
      [`#/me/memories/memory/${id}`, ME],
      [`#/me/memories/memory/${id}`, ME, fakeApi({ get: vi.fn(async () => Promise.reject(new RespondError(404, { error: "x", code: "not-found" }))) })],
      ["#/me/memories", { ...ME, signedIn: false, name: null, id: null }],
      ["#/me/memories", null],
    ];
    for (const [hash, me, api] of views) {
      show(hash, api ?? fakeApi(), me);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(screen.getAllByRole("heading", { level: 1 }), hash).toHaveLength(1);
      cleanup();
    }
  });
  it("gives the embedded Project log a back link with the app's back icon", async () => {
    show("#/me/memories/project/3/log");
    const back = await screen.findByRole("link", { name: "podium" });
    expect(back.querySelector("svg")).not.toBeNull();
    expect(back).toHaveAttribute("href", "#/me/memories/project/3");
  });
});

describe("who sees the page", () => {
  it("asks a person who is not signed in to sign in, and says the admin secret has no memories", () => {
    show("#/me/memories", fakeApi(), { ...ME, signedIn: false, name: null, id: null });
    expect(screen.getByText("Sign in to see your memories")).toBeInTheDocument();
    cleanup();
    show("#/me/memories", fakeApi(), { ...ME, name: "Admin", id: null, admin: true });
    expect(screen.getByText("The admin secret has no memories")).toBeInTheDocument();
  });
  it("says the brain is off, and asks nothing, when the Admin's flag is off", () => {
    const { api } = show("#/me/memories", fakeApi(), ME, { brainOn: false });
    expect(screen.getByText("The brain is off")).toBeInTheDocument();
    expect(api.overview).not.toHaveBeenCalled();
  });
  it("says what could not be loaded", async () => {
    show("#/me/memories", fakeApi({ overview: vi.fn(async () => Promise.reject(new RespondError(500, { error: "boom" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your memories: boom");
  });
});

describe("the overview", () => {
  it("lists each project with its counts, Global and the nav with Recently deleted and My log", async () => {
    show("#/me/memories");
    expect(await screen.findAllByTestId("project-card")).toHaveLength(2);
    const nav = screen.getByRole("navigation", { name: "My memories" });
    expect(within(nav).getByRole("link", { name: /podium/ })).toHaveAttribute("href", "#/me/memories/project/3");
    expect(within(nav).getByRole("link", { name: /Recently deleted/ })).toHaveTextContent("1");
    expect(within(nav).getByRole("link", { name: "Overview" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /My log/ })).toBeInTheDocument();
  });
  it("says nothing is saved yet, and where to turn the brain on", async () => {
    show("#/me/memories", fakeApi({ overview: vi.fn(async () => ({ ok: true, projects: [], global: 0, trash: 0 })) }));
    expect(await screen.findByText("Nothing is saved yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open My reporters" })).toHaveAttribute("href", "#/me/reporters");
  });
});

describe("a project's list", () => {
  it("asks for the filters and the sort in the query, shows a pin, who wrote a project memory and its state as a word, and pages", async () => {
    const { api } = show("#/me/memories/project/3");
    const table = await screen.findByTestId("memory-list");
    expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ project: 3, sort: "changed", page: 1, pageSize: 50 }));
    expect(within(table).getByText("Pinned:")).toBeInTheDocument();
    expect(within(table).getByText("by worker")).toBeInTheDocument();
    expect(within(table).getByText("Flagged")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "user" } });
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "project" } });
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "weight" } });
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ project: 3, type: "user", kind: "project", sort: "weight" })), { timeout: 3000 });
  });
  it("says in a Source column where a memory made from a pin came from, by place and never by message (#1515)", async () => {
    const pinned = (id: string, removedAt: number | null, heldByPin: boolean) => row({ id, source: { messageId: `m-${id}`, thread: "public:general", at: NOW - DAY, removedAt }, heldByPin, shared: false, sourceWhere: "General" });
    const list = vi.fn(async () => ({ ok: true, total: 4, page: 1, pageSize: 50, sort: "changed", rows: [pinned("a1", null, true), pinned("a2", null, false), pinned("a3", NOW, false), row({ id: "a4" }), row({ id: "a5", source: { removedAt: null }, heldByPin: true })] }));
    show("#/me/memories/project/3", fakeApi({ list }));
    const table = await screen.findByTestId("memory-list");
    expect(within(table).getByRole("columnheader", { name: "Source" })).toBeInTheDocument();
    // The last: a reader who does not read the conversation is told only that it came from a pin (#1647).
    expect(within(table).getAllByTestId("memory-source").map((c) => c.textContent)).toEqual(["Pinned in General", "Was pinned in General", "Chat removed", "Saved directly", "Pinned in a conversation you do not read"]);
    // Chat removed is the board's badge: an info shape, the words and the off colour.
    expect(within(table).getByTestId("memory-chat-removed")).toHaveClass("badge", "off");
    expect(within(table).getByTestId("memory-chat-removed").querySelector("svg")).not.toBeNull();
  });
  it("filters by a tag a row's chip names, and clears the filters", async () => {
    const { api } = show("#/me/memories/project/3");
    fireEvent.click((await screen.findAllByRole("button", { name: "style" }))[0]!);
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ tag: "style" })), { timeout: 3000 });
    fireEvent.click(await screen.findByRole("button", { name: "Clear search and filters" }));
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.not.objectContaining({ tag: "style" })), { timeout: 3000 });
  });
  it("searches through the POST route, keeps the rows of this project, and the words are in no address", async () => {
    const { api } = show("#/me/memories/project/3");
    await screen.findByTestId("memory-list");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tabs" } });
    await screen.findByText("Found one", {}, { timeout: 3000 });
    expect(api.search).toHaveBeenCalledWith(expect.objectContaining({ query: "tabs", limit: 25 }));
    expect(screen.queryByText("Other project")).toBeNull();
    expect(window.location.hash).not.toContain("tabs");
  });
  it("follows a search's cursor for more, and pages the list", async () => {
    const search = vi.fn(async (b: { cursor?: string }) => (b.cursor ? { ok: true as const, more: false, cursor: null, rows: [row({ id: "55555555-5555-5555-5555-555555555555", name: "Second page" })] } : { ok: true as const, more: true, cursor: "c1", rows: [row({ name: "First page" })] }));
    const api = fakeApi({ search });
    show("#/me/memories/project/3", api);
    await screen.findByTestId("memory-list");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "page" } });
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }, { timeout: 3000 }));
    expect(await screen.findByText("Second page")).toBeInTheDocument();
    expect(screen.getByText("First page")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "" } });
    fireEvent.change(await screen.findByLabelText("Rows per page"), { target: { value: "25" } });
    await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ pageSize: 25, page: 1 })), { timeout: 3000 });
  });

  it("says there is nothing, and what a Global memory is", async () => {
    show("#/me/memories/global", fakeApi({ list: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 50, sort: "changed", rows: [] })) }));
    expect(await screen.findByText("No memories yet")).toBeInTheDocument();
    expect(screen.getByText(/A Global memory is a preference about you/)).toBeInTheDocument();
  });
  it("is refused with the server's own words", async () => {
    show("#/me/memories/project/3", fakeApi({ list: vi.fn(async () => Promise.reject(new RespondError(403, { error: "you are not a member of this project", code: "not-a-member" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not a member");
  });
  it("is not drawn for a project that is not the person's", async () => {
    show("#/me/memories/project/99");
    expect(await screen.findByText("Not one of your projects")).toBeInTheDocument();
  });
});

describe("the Project log a maintainer who is not an Admin reads (#1433)", () => {
  it("shows the button and the alert lines on the project page, and opens the log with a way back", async () => {
    const alertRow = { source: "alert" as const, seq: 1, t: NOW - 60_000, via: "self", groupId: null, groupName: null, personId: 9, personName: "Dana", byId: null, byName: "Dana", gainedAt: NOW - 120_000, reads: 1, memories: 2, head: "Dana (an Admin) joined and read 2 memories.", rest: "It avoids the normal read notice.", text: "x", active: true };
    const accessApi = { record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "podium", total: 1, page: 1, pageSize: 25, rows: [alertRow as unknown as ProjectRecordLine], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) };
    show("#/me/memories/project/3", fakeApi(), ME, { accessApi });
    expect(await screen.findByText(/Dana \(an Admin\) joined and read 2 memories/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("project-log-button"));
    expect(window.location.hash).toBe("#/me/memories/project/3/log");
    cleanup();
    show("#/me/memories/project/3/log", fakeApi(), ME, { accessApi });
    expect(await screen.findByRole("heading", { level: 1, name: "podium: log" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "podium" })).toHaveAttribute("href", "#/me/memories/project/3");
  });
  it("is not offered to a person who is not a maintainer, nor to an Admin, who reads it in Admin", async () => {
    const accessApi = access();
    show("#/me/memories/project/5", fakeApi(), ME, { accessApi });
    await screen.findByText("No memories yet").catch(() => undefined);
    expect(screen.queryByTestId("project-log-button")).toBeNull();
    cleanup();
    show("#/me/memories/project/3", fakeApi(), { ...ME, admin: true }, { accessApi });
    await screen.findByTestId("memory-list");
    expect(screen.queryByTestId("project-log-button")).toBeNull();
    expect(accessApi.record).not.toHaveBeenCalled();
  });
});

describe("a memory's page", () => {
  const id = "11111111-1111-1111-1111-111111111111";

  describe("the Source panel of a memory made from a pin (#1515)", () => {
    const PIN_AT = new Date(2026, 11, 11, 10, 12).getTime();
    const GONE_AT = new Date(2026, 11, 15, 9, 5).getTime();
    const page = (over: Partial<MemoryDetail["memory"]>) => fakeApi({ get: vi.fn(async () => detail(over)) });

    it("while pinned: where, who pinned it and when, a way to the message, and Delete off with its reason in words beside it", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "dm:person:4|s-rc", at: PIN_AT, removedAt: null }, sourceWhere: "release-cutter, your agent", heldByPin: true, pinnedBy: { id: 4, name: "Ed", at: PIN_AT } }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(within(panel).getByRole("heading", { name: "Source" })).toBeInTheDocument();
      expect(panel).toHaveTextContent("It is pinned, so the pin and the memory live and end together.");
      expect(panel).toHaveTextContent("Made fromA pinned message in release-cutter, your agent");
      expect(panel).toHaveTextContent("Pinned byYou, Dec 11, 10:12 AM");
      const open = within(panel).getByRole("link", { name: "Open the message" });
      expect(open.getAttribute("href")).toBe(`#/chat?thread=${encodeURIComponent("dm:person:4|s-rc")}&at=${PIN_AT}&name=${encodeURIComponent("release-cutter, your agent").replace(/%20/g, "+")}`);
      const del = screen.getByTestId("memory-delete");
      expect(del).toHaveAttribute("aria-disabled", "true");
      expect(del).not.toBeDisabled();
      expect(del).not.toHaveAttribute("title");
      expect(del).toHaveAccessibleDescription("This memory is pinned in release-cutter, your agent. Unpin the message to delete the memory.");
      expect(screen.getByTestId("memory-delete-why")).toBeVisible();
    });

    it("names another person who pinned it", async () => {
      show(`#/me/memories/memory/${id}`, page({ kind: "project", source: { messageId: "m1", thread: "gch:3", at: PIN_AT, removedAt: null }, sourceWhere: "the group channel crew", heldByPin: true, pinnedBy: { id: 9, name: "Sam", at: PIN_AT } }));
      expect(await screen.findByTestId("memory-source-panel")).toHaveTextContent("Pinned bySam, Dec 11, 10:12 AM");
    });

    it("after the chat is removed: the Chat removed badge and the date, and Delete is on again", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "dm:person:4|s-sam", at: PIN_AT, removedAt: GONE_AT }, sourceWhere: "a Direct Message with Sam Reyes", heldByPin: false }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("The conversation is gone, so nothing pins it any more.");
      const badge = within(panel).getByTestId("memory-chat-removed");
      expect(badge).toHaveClass("badge", "off");
      expect(badge.querySelector("svg")).not.toBeNull();
      expect(panel).toHaveTextContent("Pinned byYou, Dec 11, 10:12 AM");
      expect(panel).toHaveTextContent("ReleasedDec 15, 9:05 AM, when the conversation was deleted for good");
      expect(within(panel).queryByRole("link", { name: "Open the message" })).toBeNull();
      expect(screen.getByTestId("memory-delete")).not.toHaveAttribute("aria-disabled");
      expect(screen.queryByTestId("memory-delete-why")).toBeNull();
    });

    it("unpinned: no longer pinned, and the message can still be opened", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "public", at: PIN_AT, removedAt: null }, sourceWhere: "General", heldByPin: false, shared: true }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("Made fromA pinned message in General. Its members read it");
      expect(panel).toHaveTextContent("StatusNo longer pinned");
      expect(within(panel).getByRole("link", { name: "Open the message" })).toBeInTheDocument();
    });

    it("to a reader who does not read the conversation, only that it came from a pin (#1647)", async () => {
      show(`#/me/memories/memory/${id}`, page({ kind: "project", mine: false, source: { removedAt: null }, heldByPin: true }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("Made fromA pinned message in a conversation you do not read");
      expect(panel).not.toHaveTextContent("Pinned by");
      expect(within(panel).queryByRole("link")).toBeNull();
    });
  });

  it("draws the text as text, with its resource, tags, references, link, history and details", async () => {
    show(`#/me/memories/memory/${id}`);
    const body = await screen.findByTestId("memory-body");
    expect(body).toHaveTextContent("<b>never markup</b>");
    expect(body.querySelector("b")).toBeNull();
    expect(screen.getByText("notes")).toBeInTheDocument();
    expect(screen.getByText("server/src/x.ts")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Other" })).toHaveAttribute("href", "#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    expect(screen.getByText("Current")).toBeInTheDocument();
    expect(screen.getByText("Never")).toBeInTheDocument();
  });

  it("says who is reading it in the red notice while an Admin reads, and only then", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({}, { adminReading: [{ admin: "Dana (an Admin)", since: NOW, until: NOW + 30_000 }] })) }));
    expect(await screen.findByTestId("memory-reading-notice")).toHaveTextContent("Dana (an Admin) (an Admin, not a member) is reading this memory");
    cleanup();
    show(`#/me/memories/memory/${id}`);
    await screen.findByTestId("memory-body");
    expect(screen.queryByTestId("memory-reading-notice")).toBeNull();
  });

  it("edits from the version it opened, and says an agent's newer version was not overwritten", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Text"), { target: { value: "Use spaces." } });
    fireEvent.change(screen.getByLabelText("Tags"), { target: { value: "Style, tabs, style" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, expect.objectContaining({ version: "v1", body: "Use spaces.", tags: ["style", "tabs"] })));
    expect(await screen.findByText("Saved. Agents get the new version.")).toBeInTheDocument();
    cleanup();
    const stale = fakeApi({ edit: vi.fn(async () => Promise.reject(new RespondError(409, { error: "newer", code: "version-mismatch" }))) });
    show(`#/me/memories/memory/${id}`, stale);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed this memory after you opened it");
    expect(stale.get).toHaveBeenCalledTimes(2);
  });

  it("marks it checked, pins it, votes and withdraws a vote, and moves it to another project or Global", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({}, { votes: { mine: { reason: "up", t: NOW }, events: 1, uses: 0 } })) });
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: /Mark as checked/ }));
    await waitFor(() => expect(api.checked).toHaveBeenCalledWith(id));
    fireEvent.click(screen.getByRole("button", { name: /Pin/ }));
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(id, true));
    expect(await screen.findByText("Pinned. It leads your lists.")).toBeInTheDocument();
    expect(screen.getByText("Pinned. It leads your lists.").closest("[role=status]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Wrong" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(id, "wrong"));
    expect(await screen.findByText("You voted wrong. The weight follows it.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Up" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Withdraw my vote" }));
    await waitFor(() => expect(api.withdrawVote).toHaveBeenCalledWith(id));
    expect(await screen.findByText("Your vote is withdrawn.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change project" }));
    fireEvent.click(await screen.findByRole("button", { name: "shop" }));
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(id, 5));
    fireEvent.click(screen.getByRole("button", { name: "Change project" }));
    fireEvent.click(await screen.findByRole("button", { name: "Global" }));
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(id, null));
  });

  it("asks before it deletes, sends the version it saw, and goes to Recently deleted", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("moves to Recently deleted");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(id, "v1"));
    await waitFor(() => expect(window.location.hash).toBe("#/me/memories/trash"));
  });

  it("offers Undo: restore it after a delete, and says it is restored", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const notices = await screen.findByTestId("notices");
    await waitFor(() => expect(notices).toHaveTextContent("Prefer tabs is in Recently deleted until"));
    fireEvent.click(within(notices).getByRole("button", { name: "Undo: restore it" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(id));
    await waitFor(() => expect(notices).toHaveTextContent("Prefer tabs is back in podium."));
  });
  it("says why an Undo that was refused did not restore", async () => {
    const api = fakeApi({ restore: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" }))) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(await within(await screen.findByTestId("notices")).findByRole("button", { name: "Undo: restore it" }));
    expect(await within(screen.getByTestId("notices")).findByRole("status")).toHaveTextContent("No such memory");
  });

  it("shows a deleted memory with the day it is gone and a Restore", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", endsAt: NOW + 29 * DAY })) });
    show(`#/me/memories/memory/${id}`, api);
    expect(await screen.findByText(/Deleted\. Gone for good on/)).toHaveTextContent("in 29 days");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(id));
  });

  it("reads a project memory of a project the person does not maintain: a vote, and a change is a request they suggest", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ kind: "project", project: { id: 5, name: "shop" } })) });
    show(`#/me/memories/memory/${id}`, api);
    expect(await screen.findByRole("button", { name: "Suggest a change…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Up" })).toBeInTheDocument();
  });

  it("opens an old version's text and the memory's log, with who and when and never any text", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Read this version" }));
    expect(await screen.findByTestId("version-text")).toHaveTextContent("old text");
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    fireEvent.click(screen.getByRole("button", { name: "Show the log" }));
    const log = await screen.findByTestId("memory-log");
    expect(within(log).getByText("You, in the console")).toBeInTheDocument();
    expect(within(log).getByText("worker, an agent")).toBeInTheDocument();
  });

  it("says what a pin did in the memory's log, in the words the project's record uses (#1515)", async () => {
    const entries = ["pin", "unpin", "pin-release", "pin-assign"].map((act, i) => ({ seq: i + 1, t: NOW - i, act, memoryId: id, personId: 4, agentName: null }));
    show(`#/me/memories/memory/${id}`, fakeApi({ log: vi.fn(async () => ({ ok: true, total: 4, page: 1, pageSize: 25, entries })) }));
    fireEvent.click(await screen.findByRole("button", { name: "Show the log" }));
    const log = await screen.findByTestId("memory-log");
    for (const w of ["Pinned in chat", "Pin removed", "Pin released because the chat was removed", "Pin assigned to another person"]) expect(within(log).getByText(w)).toBeInTheDocument();
  });

  it("says the log of a project memory is for its maintainers, in the server's words for any other refusal", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ log: vi.fn(async () => Promise.reject(new RespondError(403, { error: "x", code: "not-a-maintainer" }))) }));
    fireEvent.click(await screen.findByRole("button", { name: "Show the log" }));
    expect(await screen.findByText("The log of a project memory is for the project's maintainers.")).toBeInTheDocument();
  });

  it("says a memory that is not there, or not the person's, is not found", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not there any more, or it is not yours");
  });
});

describe("Recently deleted and My log", () => {
  const trashed = (over: Partial<MemoryListRow> = {}) => ({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", trashedByKind: "you", endsAt: NOW + 29 * DAY, ...over }) as const;
  const trashApi = (rows: MemoryListRow[], total = rows.length) => fakeApi({ trash: vi.fn(async () => ({ ok: true, total, page: 1, pageSize: 50, sort: "trashed", rows })) });

  it("lists what is in the trash as the board draws it: who, why, the day it is gone, Open and Restore, and restores one with a notice", async () => {
    const api = fakeApi();
    show("#/me/memories/trash", api);
    render(<Notices />);
    expect(await screen.findByText(/Deleted memories stay here, with all their text, for 30 days\./)).toBeInTheDocument();
    const table = await screen.findByTestId("trash-list");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Memory", "Deleted by", "Why", "Gone for good", "Actions"]);
    expect(within(table).getByText("in 29 days")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Open Prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    expect(within(table).getByText("Puts it back in podium as it was.")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Restore Prefer tabs" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalled());
    const notice = await screen.findByTestId("notices");
    await waitFor(() => expect(notice).toHaveTextContent("Prefer tabs is back in podium."));
    expect(within(notice).getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
  });
  it("says who deleted each memory and why, for each kind of deleter, and what a restore does after an Admin's delete", async () => {
    const rows = [
      row(trashed({ id: "a", name: "by-agent", trashedByKind: "agent", trashedByName: "main", trashReason: "No longer true." })),
      row(trashed({ id: "b", name: "by-admin", trashedByKind: "admin", trashedByName: "Dana", trashReason: "Held a password hint." })),
      row(trashed({ id: "c", name: "by-review", trashedByKind: "review", trashedByName: "main", trashReason: "Says the same as another." })),
      row(trashed({ id: "d", name: "by-me", trashedByKind: "you" })),
      row(trashed({ id: "e", name: "by-agent-silent", trashedByKind: "agent", trashedByName: "main" })),
      row(trashed({ id: "f", name: "by-other", trashedByKind: "person", trashedByName: null })),
    ];
    const api = trashApi(rows);
    show("#/me/memories/trash", api);
    render(<Notices />);
    const table = await screen.findByTestId("trash-list");
    for (const t of ["Your agent main", "An Admin, Dana", "You, approving a review proposal", "You", "Someone", "No longer true.", "Held a password hint.", "Says the same as another.", "Deleted in the console.", "Your agent gave no reason."]) expect(within(table).getAllByText(t).length).toBeGreaterThan(0);
    expect(within(table).getByText("Puts it back in podium as it was. It comes back personal, because an Admin deleted it.")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Restore by-admin" }));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent("by-admin is back in podium, personal, because an Admin deleted it."));
  });
  it("shows the pager only past 25 rows", async () => {
    show("#/me/memories/trash", trashApi([row(trashed())], 25));
    await screen.findByTestId("trash-list");
    expect(screen.queryByText(/Rows per page/)).toBeNull();
    cleanup();
    show("#/me/memories/trash", trashApi([row(trashed())], 26));
    expect(await screen.findByText(/Rows per page/)).toBeInTheDocument();
  });
  it("shows the pager when the page size is 10 and there are 20 rows, though 20 is under 25", async () => {
    const api = fakeApi({ trash: vi.fn(async () => ({ ok: true, total: 20, page: 1, pageSize: 10, sort: "trashed", rows: [row(trashed())] })) });
    show("#/me/memories/trash", api);
    expect(await screen.findByText(/Rows per page/)).toBeInTheDocument();
  });
  it("shows the reason an Admin gave on a deleted memory, in the list and on its page", async () => {
    const gave = trashed({ trashedByName: "Dana", trashedByKind: "admin", trashReason: "held a supplier's price" });
    const api = fakeApi({ trash: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 50, sort: "trashed", rows: [row(gave)] })), get: vi.fn(async () => detail(gave)) });
    show("#/me/memories/trash", api);
    expect(await screen.findByText("held a supplier's price")).toBeInTheDocument();
    cleanup();
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", api);
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(bar).toHaveTextContent("An Admin, Dana deleted it on");
    expect(bar).toHaveTextContent("Why: held a supplier's price");
    expect(bar).toHaveTextContent("Until then agents do not get it and search does not find it. After that its text and every version are purged.");
    expect(within(bar).getByRole("link", { name: "Back to Recently deleted" })).toHaveAttribute("href", "#/me/memories/trash");
    expect(screen.getByRole("link", { name: /All recently deleted/ })).toBeInTheDocument();
    expect(screen.queryByText("A deleted memory is not voted on.")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Votes" })).toBeNull();
  });
  it("offers Compare the two for a deleted duplicate, red for what is only in the deleted one and green for what stays", async () => {
    const dup = detail({ ...trashed(), body: "same\nonly deleted", duplicateOf: { id: "22222222-2222-2222-2222-222222222222", name: "Other" } });
    const get = vi.fn(async (id: string) => (id === "22222222-2222-2222-2222-222222222222" ? detail({ id, name: "Other", body: "same\nonly kept" }) : dup));
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get }));
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(bar).toHaveTextContent("It duplicates Other.");
    fireEvent.click(within(bar).getByRole("button", { name: "Compare the two" }));
    const diff = await screen.findByRole("group", { name: "The deleted memory against the one that stays" });
    expect(diff).toHaveTextContent("only deleted");
    expect(diff).toHaveTextContent("only kept");
    expect(screen.getByText(/Red is only in the deleted memory\. Green is only in Other, which stays\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(screen.queryByRole("group", { name: "The deleted memory against the one that stays" })).toBeNull();
  });
  it("says why Compare the two failed, and offers none for a memory nothing replaces", async () => {
    const dup = detail({ ...trashed(), duplicateOf: { id: "22222222-2222-2222-2222-222222222222", name: "Other" } });
    const get = vi.fn(async (id: string) => (id === "22222222-2222-2222-2222-222222222222" ? Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" })) : dup));
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get }));
    fireEvent.click(await screen.findByRole("button", { name: "Compare the two" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No such memory");
    cleanup();
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get: vi.fn(async () => detail(trashed())) }));
    await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(screen.queryByRole("button", { name: "Compare the two" })).toBeNull();
  });
  it("restores from a deleted memory's page with the tip and a notice with no Open it, and says nothing is deleted when it is empty", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail(trashed({ trashedByKind: "admin", trashedByName: "Dana" }))) });
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", api);
    render(<Notices />);
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(within(bar).getByText("Puts it back in podium as it was, with its history. It comes back personal, because an Admin deleted it.")).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalled());
    const notice = await screen.findByTestId("notices");
    await waitFor(() => expect(notice).toHaveTextContent("Prefer tabs is back in podium, personal, because an Admin deleted it."));
    expect(within(notice).queryByRole("link", { name: "Open it" })).toBeNull();
    cleanup();
    show("#/me/memories/trash", trashApi([], 0));
    expect(await screen.findByText("Nothing was deleted")).toBeInTheDocument();
    expect(screen.getByText("When you, your agent, a review or an Admin deletes a memory, it waits here for 30 days.")).toBeInTheDocument();
    cleanup();
    show("#/me/memories/trash", fakeApi({ trash: vi.fn(async () => Promise.reject(new RespondError(500, { error: "broken", code: "x" }))) }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
  it("lists the person's own log", async () => {
    show("#/me/memories/log");
    const log = await screen.findByTestId("my-log");
    expect(within(log).getByText("You, in the console")).toBeInTheDocument();
    expect(within(log).getByText("worker, an agent")).toBeInTheDocument();
  });
});

describe("live updates", () => {
  it("asks again when the brain counter moves, at most once a second, and on no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { api, rerender } = show("#/me/memories/project/3");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const first = (api.list as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(first).toBeGreaterThan(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600_000);
      });
      expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first);
      // The first signal after a quiet while is answered at once; the ones that follow inside the second are one more read when it ends.
      rerender(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 1);
      rerender(2);
      rerender(3);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect((api.list as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});
