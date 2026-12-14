// Search in Chat (#1036, mockup/podium-align-chat.html sections 6 to 8): the field, the results pane and its states, the filters by id, paging over the merged routes, and an Admin's search of
// group channels they are not in: the warning with Cancel, the red note with Stop, the keep-alive, and the admin secret.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within, act, waitFor } from "@testing-library/react";
import { useState } from "react";
import { chatApi, type ChatApi } from "../chatData";
import { NO_FILTERS, type SearchBody, type SearchFilters, type SearchItem, type SearchRoute } from "../chatSearch";
import { RespondError } from "../respondApi";
import { ChatSearchField, ChatSearchPane, namesOf, type SearchContext } from "./ChatSearch";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const T = new Date(2026, 11, 11, 9, 30).getTime();
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 320))));

const item = (id: string, thread: string, text: string, over: Partial<SearchItem> = {}): SearchItem => ({ id, audience: "public", thread, at: T - Number(id.replace(/\D/g, "") || 0) * 60_000, pinned: false, authorKind: "person", author: "person:2", authorName: "Maya Okafor", text, editedAt: null, ...over });

/** A fake of the search routes: each answers its own rows only, narrowed and paged as the server does, and remembers every body it was sent. */
function fakeSearch(rows: Partial<Record<SearchRoute, SearchItem[]>>, fail: Partial<Record<SearchRoute, RespondError>> = {}) {
  const search = vi.fn(async (route: SearchRoute, body: SearchBody) => {
    if (fail[route]) throw fail[route];
    const all = (rows[route] ?? [])
      .filter((i) => (!body.conversation || i.thread === body.conversation) && (body.from === undefined || i.at >= body.from) && (body.to === undefined || i.at <= body.to) && body.query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => i.text.toLowerCase().includes(w)))
      .sort((a, b) => (a.pinned === b.pinned ? b.at - a.at || (a.id < b.id ? -1 : 1) : a.pinned ? -1 : 1));
    return { ok: true as const, audience: all[0]?.audience ?? ("public" as const), items: all.slice(body.offset, body.offset + body.limit), total: all.length, offset: body.offset, limit: body.limit };
  });
  const searchReading = vi.fn(async (picked: number[]) => ({ ok: true as const, channels: picked }));
  return { api: { search, searchReading } as unknown as ChatApi, search, searchReading };
}

const CTX: SearchContext = {
  conversations: [
    { thread: "public", name: "General", audience: "public" },
    { thread: "public:release-notes", name: "release-notes", audience: "public" },
    { thread: "gch:3", name: "platform-team", audience: "gchannel" },
    { thread: "dm:person:ed|s-rc", name: "release-cutter", audience: "direct" },
  ],
  authors: [
    { kind: "person", id: 2, name: "Maya Okafor" },
    { kind: "agent", sessionId: "s-rc", name: "release-cutter" },
  ],
  nameOf: (t) => ({ public: "General", "public:release-notes": "release-notes", "gch:3": "platform-team", "dm:person:ed|s-rc": "release-cutter" })[t] ?? null,
  readAs: null,
  secret: false,
  as: "Dana Whitlock",
};
const ADMIN: SearchContext = { ...CTX, conversations: [...CTX.conversations, { thread: "gch:7", name: "data-ml", audience: "gchannel", other: { groupId: 7, members: 2 } }] };

/** The pane as Chat draws it: the query, the filters it owns, and what it says. */
function Pane(p: { api: ChatApi; query?: string; ctx?: SearchContext; filters?: SearchFilters; onOpen?: (i: SearchItem, n: string) => void; onSaid?: (s: string) => void; rev?: number }) {
  const [filters, setFilters] = useState<SearchFilters>(p.filters ?? NO_FILTERS);
  return <ChatSearchPane api={p.api} query={p.query ?? ""} run={1} filters={filters} onFilters={setFilters} ctx={p.ctx ?? CTX} rev={p.rev ?? 0} onOpen={p.onOpen ?? (() => {})} onClear={() => {}} onBack={() => {}} onSaid={p.onSaid ?? (() => {})} focus={0} />;
}

const HITS: Partial<Record<SearchRoute, SearchItem[]>> = {
  public: [item("m1", "public", "Does the retry loop also cover the offline outbox?", { authorName: "Sam Reyes", author: "person:4" }), item("m5", "public:release-notes", "Fixed: the retry loop now backs off.", { pinned: true })],
  "group-channels": [item("m2", "gch:3", "Root cause is the retry loop, which never backs off. See #1521.", { pinned: true, audience: "gchannel" }), item("m9", "gch:3", "Checked the retry loop test.", { audience: "gchannel" })],
  dm: [item("m3", "dm:person:ed|s-rc", "I capped the retry loop at five tries for v1.8.", { audience: "direct", authorKind: "agent", author: "agent:s-rc", authorName: "release-cutter" })],
};

describe("the search field", () => {
  it("is labelled, keeps what is typed, and searches on Enter", () => {
    const onSearch = vi.fn();
    const onChange = vi.fn();
    render(<ChatSearchField value="retry" onChange={onChange} onSearch={onSearch} />);
    const input = screen.getByRole("searchbox", { name: "Search all your chats" });
    expect(screen.getByRole("search", { name: "Search Chat" })).toContainElement(input);
    fireEvent.change(input, { target: { value: "retry loop" } });
    expect(onChange).toHaveBeenCalledWith("retry loop");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it("sends the query in a POST body to the audience's own route, never in the address", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, audience: "public", items: [], total: 0, offset: 0, limit: 50 }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await chatApi.search("dm", { query: "secret words", offset: 0, limit: 50 });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/fleet/respond/chat/search/dm");
    expect(url).not.toContain("secret");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["X-Podium-Respond"]).toBe("1");
    expect(JSON.parse(init.body as string)).toEqual({ query: "secret words", offset: 0, limit: 50 });
  });
});

describe("the results pane", () => {
  it("starts by saying what a search covers, and asks nothing", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} />);
    await settle();
    expect(screen.getByRole("heading", { name: "Search chat" })).toBeInTheDocument();
    expect(screen.getByText("A search covers what you can read now:")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Filters" })).toBeInTheDocument();
    expect(f.search).not.toHaveBeenCalled();
  });

  it("asks every audience's route and merges them: pinned first under their heading, then the newest, each named with its conversation", async () => {
    const said = vi.fn();
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry loop" onSaid={said} />);
    await settle();
    expect(f.search.mock.calls.map((c) => c[0]).sort()).toEqual(["conversations", "dm", "group-channels", "my-group", "public"]);
    for (const [, body] of f.search.mock.calls) expect(body).toEqual({ query: "retry loop", offset: 0, limit: 50 });
    expect(screen.getByRole("heading", { name: "Results for “retry loop”" })).toBeInTheDocument();
    expect(screen.getByText("5 results in 4 conversations")).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Search results" });
    const heads = within(list).getAllByText(/^(Pinned|Other results)$/, { selector: ".ch-day span" }).map((x) => x.textContent);
    expect(heads).toEqual(["Pinned", "Other results"]);
    const hits = screen.getAllByTestId("chat-search-hit");
    expect(hits.map((h) => h.querySelector(".sx-top .nm")!.textContent)).toEqual(["platform-team", "release-notes", "General", "release-cutter", "platform-team"]);
    expect(hits[0]).toHaveTextContent("Group channel");
    expect(within(hits[0]!).getByText("Pinned")).toBeInTheDocument();
    expect(within(hits[0]!).getByText("#1521", { selector: ".chip" })).toBeInTheDocument();
    expect(within(hits[3]!).getByText("v1.8", { selector: ".chip" })).toBeInTheDocument();
    // The words searched for are marked, as text, never as HTML.
    expect([...hits[2]!.querySelectorAll(".sx-tx b")].map((b) => b.textContent)).toEqual(["retry", "loop"]);
    expect(said).toHaveBeenCalledWith("5 results. Page 1.");
    // One page: the count and the page size, no page buttons.
    expect(screen.getByText("Showing 1–5 of 5")).toBeInTheDocument();
  });

  it("draws a text that looks like markup as text", async () => {
    const f = fakeSearch({ public: [item("m1", "public", "retry <img src=x onerror=alert(1)>")] });
    render(<Pane api={f.api} query="retry" />);
    await settle();
    expect(document.querySelector(".sx-tx img")).toBeNull();
    expect(screen.getByTestId("chat-search-hit")).toHaveTextContent("<img src=x onerror=alert(1)>");
  });

  it("opens a result's conversation", async () => {
    const onOpen = vi.fn();
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry" onOpen={onOpen} />);
    await settle();
    fireEvent.click(within(screen.getAllByTestId("chat-search-hit")[3]!).getByRole("button", { name: /^Open the conversation release-cutter/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "m3", thread: "dm:person:ed|s-rc" }), "release-cutter");
  });

  it("pages the merged list the same as one list would, asking each route only for what it has not sent", async () => {
    const many = (route: SearchRoute, n: number, prefix: string) => Array.from({ length: n }, (_, i) => item(`${prefix}${i + 1}`, route === "public" ? "public" : "gch:3", `retry ${prefix}${i + 1}`, { at: T - (i * 3 + prefix.length) * 60_000, pinned: i % 17 === 0 }));
    const rows = { public: many("public", 40, "p"), "group-channels": many("group-channels", 30, "gg") };
    const f = fakeSearch(rows);
    const all = [...rows.public, ...rows["group-channels"]].sort((a, b) => (a.pinned === b.pinned ? b.at - a.at || (a.id < b.id ? -1 : 1) : a.pinned ? -1 : 1));
    render(<Pane api={f.api} query="retry" />);
    await settle();
    const ids = () => screen.getAllByTestId("chat-search-hit").map((h) => h.querySelector(".sx-tx")!.textContent!.replace("retry ", ""));
    expect(ids()).toEqual(all.slice(0, 50).map((i) => i.id));
    expect(screen.getByText("Showing 1–50 of 70")).toBeInTheDocument();
    const calls = f.search.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await settle();
    expect(ids()).toEqual(all.slice(50, 100).map((i) => i.id));
    expect(screen.getByText("Showing 51–70 of 70")).toBeInTheDocument();
    // Page 2 asked each route that had more for its next rows only.
    const more = f.search.mock.calls.slice(calls).map((c) => [c[0], c[1].offset, c[1].limit]);
    expect(more).toEqual([["public", 50, 50]].filter(() => rows.public.length > 50));
    // Rows per page reads from the start again.
    fireEvent.change(screen.getByRole("combobox", { name: "Rows per page" }), { target: { value: "25" } });
    await settle();
    expect(screen.getByText("Showing 1–25 of 70")).toBeInTheDocument();
  });

  it("says when nothing matches, what was searched, and offers to clear the filters", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry loop" filters={{ ...NO_FILTERS, from: "2026-12-12" }} />);
    await settle();
    expect(screen.getByTestId("chat-search-none")).toHaveTextContent("No message matches “retry loop” with these filters.");
    expect(screen.getByTestId("chat-search-none")).toHaveTextContent("A group channel you left, and an archived one, are not searched.");
    fireEvent.click(screen.getByRole("button", { name: "Clear the filters" }));
    await settle();
    expect(screen.getAllByTestId("chat-search-hit")).toHaveLength(5);
  });

  it("names a route that failed, keeps the others' results, and tries again", async () => {
    const f = fakeSearch(HITS, { dm: new RespondError(500, { error: "storage is down" }) });
    render(<Pane api={f.api} query="retry" />);
    await settle();
    expect(screen.getByTestId("chat-search-error")).toHaveTextContent("Could not search your Direct Messages: storage is down. The results leave it out.");
    expect(screen.getAllByTestId("chat-search-hit")).toHaveLength(4);
    const before = f.search.mock.calls.length;
    fireEvent.click(within(screen.getByTestId("chat-search-error")).getByRole("button", { name: "Try again" }));
    await settle();
    expect(f.search.mock.calls.length).toBe(before + 5);
  });

  it("sends the filters by id: a conversation's thread, an author's id, the days and an issue", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry" />);
    await settle();
    const conv = screen.getByRole("combobox", { name: "Conversation" });
    fireEvent.change(conv, { target: { value: "platf" } });
    expect(within(screen.getByRole("listbox", { name: "conversations" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["platform-teamGroup channel"]);
    fireEvent.keyDown(conv, { key: "Enter" });
    const author = screen.getByRole("combobox", { name: "Author" });
    fireEvent.change(author, { target: { value: "maya" } });
    fireEvent.keyDown(author, { key: "Enter" });
    expect(author).toHaveValue("Maya Okafor");
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("Issue or milestone"), { target: { value: "#1521" } });
    f.search.mockClear();
    await settle();
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0]![0]).toBe("group-channels");
    expect(f.search.mock.calls[0]![1]).toEqual({ query: "retry", conversation: "gch:3", author: { kind: "person", id: 2 }, from: new Date(2026, 10, 1).getTime(), issue: "#1521", offset: 0, limit: 50 });
    expect(screen.getByRole("group", { name: "Conversations searched" })).toHaveTextContent("platform-team");
    // Typing over the chosen author lets the author go.
    fireEvent.change(author, { target: { value: "Maya Okafo" } });
    f.search.mockClear();
    await settle();
    expect(f.search.mock.calls[0]![1].author).toBeUndefined();
    // Removing the conversation searches every audience again.
    fireEvent.click(screen.getByRole("button", { name: "Remove platform-team" }));
    f.search.mockClear();
    await settle();
    expect(f.search).toHaveBeenCalledTimes(5);
  });

  it("says what is wrong with a filter, and does not send it", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry" filters={{ ...NO_FILTERS, link: "soon", from: "2026-12-10", to: "2026-12-01" }} />);
    await settle();
    expect(screen.getByText("Type an issue such as #1521 or a milestone such as v1.8.")).toBeInTheDocument();
    expect(screen.getByText(/From is after To/)).toBeInTheDocument();
    expect(screen.getByLabelText("Issue or milestone")).toHaveAttribute("aria-invalid", "true");
    expect(f.search.mock.calls[0]![1]).toEqual({ query: "retry", offset: 0, limit: 50 });
  });

  it("reads again when the chat signal moves, so a pin shows without a refresh", async () => {
    const rows = { public: [item("m1", "public", "retry one")] };
    const f = fakeSearch(rows);
    const view = render(<Pane api={f.api} query="retry" rev={1} />);
    await settle();
    expect(within(screen.getByTestId("chat-search-hit")).queryByText("Pinned")).toBeNull();
    rows.public[0]!.pinned = true;
    view.rerender(<Pane api={f.api} query="retry" rev={2} />);
    await settle();
    expect(within(screen.getByTestId("chat-search-hit")).getByText("Pinned")).toBeInTheDocument();
  });

  it("tells an Admin reading as someone that search is their own", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry" ctx={{ ...CTX, readAs: "Maya Okafor" }} />);
    await settle();
    expect(screen.getByText(/Search covers your own conversations, never theirs\./)).toBeInTheDocument();
  });
});

describe("the admin secret", () => {
  it("is told it cannot search, and nothing is asked", async () => {
    const f = fakeSearch(HITS);
    render(<Pane api={f.api} query="retry" ctx={{ ...CTX, secret: true }} />);
    await settle();
    expect(screen.getByTestId("chat-search-secret")).toHaveTextContent("The admin secret cannot search Chat.");
    expect(screen.queryByRole("group", { name: "Filters" })).toBeNull();
    expect(f.search).not.toHaveBeenCalled();
  });

  it("is told the same when a route refuses it", async () => {
    const no = new RespondError(403, { error: "The admin secret has no Chat of its own to search.", reason: "needs-person" });
    const f = fakeSearch(HITS, { public: no, "my-group": no, dm: no, conversations: no, "group-channels": no });
    render(<Pane api={f.api} query="retry" />);
    await settle();
    expect(screen.getByTestId("chat-search-secret")).toBeInTheDocument();
    expect(screen.queryByTestId("chat-search-error")).toBeNull();
  });
});

describe("an Admin searches group channels they are not in (D14, D15, Q6)", () => {
  const ADMIN_ROWS: Partial<Record<SearchRoute, SearchItem[]>> = {
    ...HITS,
    "group-channels": [...(HITS["group-channels"] ?? []), item("m7", "gch:7", "The retry loop in the training sync.", { audience: "gchannel", pinned: true, authorName: "Boris Nilsen", author: "person:6" })],
  };
  const pick = () => {
    const conv = screen.getByRole("combobox", { name: "Conversation" });
    fireEvent.change(conv, { target: { value: "data" } });
    const opt = within(screen.getByRole("listbox", { name: "conversations" })).getByRole("option");
    expect(opt).toHaveTextContent("not yours: searching it tells its 2 members");
    fireEvent.keyDown(conv, { key: "Enter" });
  };

  it("searches nothing until the warning is accepted, and Cancel tells no one", async () => {
    const said = vi.fn();
    const f = fakeSearch(ADMIN_ROWS);
    render(<Pane api={f.api} query="retry" ctx={ADMIN} onSaid={said} />);
    await settle();
    pick();
    f.search.mockClear();
    await settle();
    expect(f.search).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-search-pick")).toHaveTextContent("You are not in data-ml. Searching it asks first, and tells its 2 members.");
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    const dialog = screen.getByRole("alertdialog", { name: "Search data-ml as an Admin?" });
    expect(dialog).toHaveTextContent("all 2 members are told, in the console and in podium-reporter, for as long as you search");
    expect(dialog).toHaveTextContent("never the text");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(f.search).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledWith("Nothing was searched, and no one was told.");
  });

  it("after the warning, searches the picked channel only, shows the red note with Stop, keeps the read open every 15 seconds, and Stop ends it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const said = vi.fn();
    const f = fakeSearch(ADMIN_ROWS);
    render(<Pane api={f.api} query="retry" ctx={ADMIN} onSaid={said} />);
    await settle();
    pick();
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    f.search.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Search and tell 2 members" }));
    await settle();
    expect(f.search).toHaveBeenCalledTimes(1);
    expect(f.search.mock.calls[0]).toEqual(["group-channels", { query: "retry", conversation: "gch:7", picked: [7], confirm: true, offset: 0, limit: 50 }]);
    expect(screen.getAllByTestId("chat-search-hit")).toHaveLength(1);
    const note = screen.getByTestId("chat-search-admin-reading");
    expect(note).toHaveTextContent("You are searching data-ml as an Admin. You cannot send here. All 2 members are told, in the console and in the reporter, while you search. Podium logs that you searched it, never the text.");
    expect(screen.getByText("Admin reading data-ml")).toBeInTheDocument();
    await act(async () => void vi.advanceTimersByTime(15_000));
    expect(f.searchReading).toHaveBeenCalledWith([7]);
    fireEvent.click(within(note).getByRole("button", { name: "Stop" }));
    await settle();
    expect(screen.queryByTestId("chat-search-admin-reading")).toBeNull();
    expect(said).toHaveBeenCalledWith("You stopped searching data-ml. The members' notice clears in about 30 seconds.");
    f.searchReading.mockClear();
    await act(async () => void vi.advanceTimersByTime(30_000));
    expect(f.searchReading).not.toHaveBeenCalled();
    // The search goes on over the Admin's own conversations, without the channel.
    expect(f.search.mock.calls[f.search.mock.calls.length - 1]![1].picked).toBeUndefined();
  });

  it("asks again when the server says the warning was not accepted, and says when the read has lapsed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const f = fakeSearch(ADMIN_ROWS);
    render(<Pane api={f.api} query="retry" ctx={ADMIN} />);
    await settle();
    pick();
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    fireEvent.click(screen.getByRole("button", { name: "Search and tell 2 members" }));
    await settle();
    f.searchReading.mockRejectedValueOnce(new RespondError(409, { error: "This search is not open any more.", reason: "confirm" }));
    await act(async () => void vi.advanceTimersByTime(15_000));
    await settle();
    expect(screen.getByText("Your search of data-ml is not open any more.")).toBeInTheDocument();
    expect(screen.getByTestId("chat-search-pick")).toBeInTheDocument();
  });

  it("counts no members when several channels are picked, since one person may be in more than one of them", async () => {
    const two = [
      { thread: "gch:7", name: "data-ml", audience: "gchannel" as const, other: { groupId: 7, members: 2 } },
      { thread: "gch:8", name: "infra", audience: "gchannel" as const, other: { groupId: 8, members: 3 } },
    ];
    const ctx: SearchContext = { ...CTX, conversations: [...CTX.conversations, ...two] };
    const f = fakeSearch(ADMIN_ROWS);
    render(<Pane api={f.api} query="retry" ctx={ctx} filters={{ ...NO_FILTERS, conversations: two }} />);
    await settle();
    expect(screen.getByTestId("chat-search-pick")).toHaveTextContent("You are not in data-ml and infra. Searching them asks first, and tells their members.");
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    const dialog = screen.getByRole("alertdialog", { name: "Search data-ml and infra as an Admin?" });
    expect(dialog).toHaveTextContent("so all their members are told, in the console and in podium-reporter");
    expect(dialog).not.toHaveTextContent(/\d+ members/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Search and tell the members" }));
    await settle();
    expect(screen.getByTestId("chat-search-admin-reading")).toHaveTextContent("You are searching data-ml and infra as an Admin. You cannot send here. All their members are told, in the console and in the reporter, while you search.");
  });

  it("says the server's words when the search cannot be recorded, and shows nothing it did not search", async () => {
    const f = fakeSearch(ADMIN_ROWS, { "group-channels": new RespondError(503, { error: "The group channels cannot be searched here: the search cannot be recorded, so it was not made.", reason: "not-recorded" }) });
    render(<Pane api={f.api} query="retry" ctx={ADMIN} />);
    await settle();
    pick();
    fireEvent.click(screen.getByTestId("chat-search-ask"));
    fireEvent.click(screen.getByRole("button", { name: "Search and tell 2 members" }));
    await settle();
    expect(screen.getByTestId("chat-search-error")).toHaveTextContent("Could not search: The group channels cannot be searched here: the search cannot be recorded, so it was not made. Nothing was found.");
    expect(screen.queryByTestId("chat-search-hit")).toBeNull();
    expect(screen.queryByTestId("chat-search-admin-reading")).toBeNull();
  });
});

describe("namesOf", () => {
  it("joins names in words", () => {
    expect(namesOf([])).toBe("");
    expect(namesOf(["a"])).toBe("a");
    expect(namesOf(["a", "b", "c"])).toBe("a, b and c");
  });
});

it("waits for the filters to rest before it asks", async () => {
  const f = fakeSearch(HITS);
  render(<Pane api={f.api} query="retry" />);
  await waitFor(() => expect(f.search).toHaveBeenCalledTimes(5));
});
