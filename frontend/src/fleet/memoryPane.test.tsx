// The Memory tab of the Activity window (#1428, SPEC 13.8, mockup/podium-memory-notices.html view 1): the owner reads the searches the session made, newest first and paged, and is shown new ones without a refresh; anyone else
// is told so and nothing is requested; the tab is the orchestrator's and only with the brain on; the text of a query is drawn as text.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { RespondModal } from "./components/Respond";
import { MemoryPane, type FetchQueries } from "./components/MemoryPane";
import { makeSession } from "./fixtures";
import { RespondProvider, useRespond } from "./useRespond";
import type { MemoryQueriesRead, MemoryQueryRow, RespondApi } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = new Date(2026, 10, 27, 15, 0, 0).getTime();
const ED: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };
const DANA: RespondMe = { enabled: true, signedIn: true, name: "Dana", id: 5, admin: false };
const ROOT: RespondMe = { enabled: true, signedIn: true, name: "Root", id: 7, admin: true };
const SESSION = makeSession({ id: "s1", name: "shop-api", owner: "Ed", ownerId: 4, reporterVersion: "0.13.0", activityFeed: true });

const row = (n: number, over: Partial<MemoryQueryRow> = {}): MemoryQueryRow => ({ id: `q${n}`, t: NOW - n * 60_000, sessionId: "s1", text: `search ${n}`, projectId: null, ms: 3, memories: [], gone: 0, ...over });
const page = (rows: MemoryQueryRow[], over: Partial<MemoryQueriesRead> = {}): MemoryQueriesRead => ({ ok: true, total: rows.length, page: 1, pageSize: 25, rows, ...over });

const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

function api(me: RespondMe) {
  return { me: vi.fn(async () => me), signIn: vi.fn(), signOut: vi.fn() } as unknown as RespondApi;
}
function setHidden(hidden: boolean) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (hidden ? "hidden" : "visible") });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
async function pane(me: RespondMe, fetchQueries: FetchQueries, every = 5) {
  const out = render(
    <RespondProvider api={api(me)} flagsOn>
      <MemoryPane s={SESSION} every={every} fetchQueries={fetchQueries} />
    </RespondProvider>,
  );
  await flush();
  return out;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the owner", () => {
  it("reads the searches newest first under their day, with the memories that came back linked and a count of those that are gone", async () => {
    const fetchQueries = vi.fn<FetchQueries>(async () =>
      page([
        row(1, { text: "Tidy the error responses", memories: [{ id: "m1", name: "feedback_api-errors" }], gone: 1 }),
        row(2, { text: "how are invoice PDFs made" }),
        row(3, { t: NOW - 26 * 3_600_000, text: "Which date format does the export use?", memories: [{ id: "m2", name: "project_export-dates" }, { id: "m3", name: "project_two" }] }),
      ]),
    );
    await pane(ED, fetchQueries);
    expect(fetchQueries).toHaveBeenCalledWith("s1", 1, 25);
    const list = screen.getByRole("list", { name: "Memory searches, newest first" });
    const items = [...list.querySelectorAll("li")].map((li) => li.textContent);
    expect(items[0]).toBe("Today");
    expect(items[1]).toContain("Tidy the error responses");
    expect(items[1]).toContain("Came back:feedback_api-errorsand 1 memory you can no longer read");
    expect(items[2]).toContain("No memory came back.");
    expect(items[3]).toBe("Yesterday");
    expect(within(list).getByRole("link", { name: "feedback_api-errors" })).toHaveAttribute("href", "#/me/memories/memory/m1");
    expect(screen.getByText("3 searches kept")).toBeInTheDocument();
    expect(screen.getByText("Updated 0s ago")).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: /Showing/ })).toBeNull();
  });

  it("draws a query as text and cuts a long one to three lines until Show all", async () => {
    const long = `<b>${"word ".repeat(60)}</b>`;
    await pane(ED, async () => page([row(1, { text: long })]));
    const text = screen.getByText((_, el) => el?.classList.contains("mq-text") === true);
    expect(text.textContent).toBe(long);
    expect(text.querySelector("b")).toBeNull();
    expect(text).toHaveClass("mq-cut");
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(text).not.toHaveClass("mq-cut");
    fireEvent.click(screen.getByRole("button", { name: "Show less" }));
    expect(text).toHaveClass("mq-cut");
  });

  it("says nothing was searched yet, and in the words of an error while the server cannot be reached", async () => {
    const fetchQueries = vi.fn<FetchQueries>().mockRejectedValueOnce(new TypeError("offline")).mockResolvedValue(page([]));
    await pane(ED, fetchQueries);
    expect(screen.getByText("Could not reach the server, retrying.")).toBeInTheDocument();
    expect(screen.getByText("Could not reach the server, retrying")).toBeInTheDocument();
    await wait(5_000);
    expect(screen.getByText(/No memory searches yet/)).toBeInTheDocument();
    expect(screen.getByText("0 searches kept")).toBeInTheDocument();
  });

  it("shows a new search without a refresh: it asks again on the window's interval, and not while the page is hidden", async () => {
    const answers = [page([row(1)]), page([row(0, { text: "a new search" }), row(1)], { total: 2 })];
    const fetchQueries = vi.fn<FetchQueries>(async () => answers.shift() ?? page([]));
    await pane(ED, fetchQueries, 10);
    expect(screen.queryByText("a new search")).toBeNull();
    await wait(9_000);
    expect(fetchQueries).toHaveBeenCalledTimes(1);
    await wait(1_000);
    expect(screen.getByText("a new search")).toBeInTheDocument();
    expect(screen.getByText("2 searches kept")).toBeInTheDocument();
    setHidden(true);
    const before = fetchQueries.mock.calls.length;
    await wait(60_000);
    expect(fetchQueries.mock.calls.length).toBe(before);
    setHidden(false);
    await flush();
    expect(fetchQueries.mock.calls.length).toBe(before + 1);
  });

  it("pages at 25, 50 or 100, newest first, and starts over from the first page when the size changes", async () => {
    const fetchQueries = vi.fn<FetchQueries>(async (_s, p, size) => page(Array.from({ length: size }, (_, i) => row(i + (p - 1) * size)), { total: 140, page: p, pageSize: size }));
    await pane(ED, fetchQueries);
    expect(screen.getByText("Showing 1 to 25 of 140")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await flush();
    expect(fetchQueries).toHaveBeenLastCalledWith("s1", 2, 25);
    expect(screen.getByText("Showing 26 to 50 of 140")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Rows per page" }), { target: { value: "100" } });
    await flush();
    expect(fetchQueries).toHaveBeenLastCalledWith("s1", 1, 100);
    expect(screen.getByText("Showing 1 to 100 of 140")).toBeInTheDocument();
  });

  it("moves back to the last page when searches are removed under the reader and the page they are on is empty", async () => {
    let total = 60;
    const fetchQueries = vi.fn<FetchQueries>(async (_s, p, size) => {
      const start = (p - 1) * size;
      const rows = Array.from({ length: Math.max(0, Math.min(size, total - start)) }, (_, i) => row(start + i));
      return page(rows, { total, page: p, pageSize: size });
    });
    await pane(ED, fetchQueries);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await flush();
    expect(screen.getByText("Showing 51 to 60 of 60")).toBeInTheDocument();
    total = 40;
    await wait(5000);
    await flush();
    expect(fetchQueries).toHaveBeenLastCalledWith("s1", 2, 25);
    expect(screen.getByText("Showing 26 to 40 of 40")).toBeInTheDocument();
    expect(screen.queryByText(/No memory searches yet/)).toBeNull();
  });

  it("shows no pager for a page's worth or less", async () => {
    await pane(ED, async () => page([row(1)]));
    expect(screen.queryByText(/Showing/)).toBeNull();
  });
});

describe("anyone else", () => {
  it("is told who can read it, and nothing is asked of the server: another person, an Admin, and no one signed in", async () => {
    const asked = vi.fn<FetchQueries>(async () => page([row(1, { text: "SECRET QUERY" })]));
    for (const [me, words] of [
      [DANA, "Only Ed can read the memory searches of this session. If that is you, sign in as Ed."],
      [ROOT, "Only Ed can read the memory searches of this session. An Admin cannot. Nothing was read."],
      [{ enabled: true, signedIn: false } as RespondMe, "Sign in to read the memory searches of this session. Only Ed can read them."],
    ] as const) {
      const { unmount } = await pane(me, asked);
      expect(screen.getByText(words)).toBeInTheDocument();
      expect(screen.getByText("Nothing to show")).toBeInTheDocument();
      expect(screen.queryByText(/SECRET QUERY/)).toBeNull();
      unmount();
    }
    await wait(60_000);
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("the tab in the Activity window", () => {
  const body = (url: string) =>
    url.includes("/brain/queries") ? page([row(1, { text: "a search in the window" })]) : { entries: [], background: [], since: NOW, live: true, enabled: true, serverTime: NOW };
  const open = async (props: { brainOn?: boolean; me?: RespondMe }) => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return { ok: true, status: 200, text: async () => JSON.stringify(body(url)), json: async () => body(url) };
      }),
    );
    function Opener() {
      const ctx = useRespond();
      return ctx?.openFor ? <RespondModal s={SESSION} now={NOW} adminFeedOn brainOn={props.brainOn} /> : <button onClick={() => ctx?.open(SESSION.id)}>open</button>;
    }
    render(
      <RespondProvider api={api(props.me ?? ED)} flagsOn>
        <Opener />
      </RespondProvider>,
    );
    await flush();
    fireEvent.click(screen.getByText("open"));
    await flush();
    return { dialog: within(screen.getByRole("dialog")), urls };
  };

  it("is a third tab beside Output and Background with the brain on, and selecting it shows the searches", async () => {
    const { dialog, urls } = await open({ brainOn: true });
    expect(dialog.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Output", "Background", "Memory"]);
    expect(urls.some((u) => u.includes("/brain/queries"))).toBe(false);
    fireEvent.click(dialog.getByRole("tab", { name: "Memory" }));
    await flush();
    expect(dialog.getByRole("tab", { name: "Memory" })).toHaveAttribute("aria-selected", "true");
    expect(dialog.getByText("a search in the window")).toBeInTheDocument();
    expect(urls.filter((u) => u.includes("/brain/queries"))).toEqual(["/api/fleet/respond/brain/queries?session=s1&page=1&pageSize=25"]);
    // The arrow keys move among all three, and wrap.
    fireEvent.keyDown(dialog.getByRole("tab", { name: "Memory" }), { key: "ArrowRight" });
    expect(dialog.getByRole("tab", { name: "Output" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(dialog.getByRole("tab", { name: "Output" }), { key: "ArrowLeft" });
    expect(dialog.getByRole("tab", { name: "Memory" })).toHaveFocus();
  });

  it("is not there with the brain off", async () => {
    const { dialog } = await open({ brainOn: false });
    expect(dialog.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Output", "Background"]);
  });

  it("tells an Admin who is not the owner that only the owner reads it, and asks the server for nothing", async () => {
    const { dialog, urls } = await open({ brainOn: true, me: ROOT });
    fireEvent.click(dialog.getByRole("tab", { name: "Memory" }));
    await flush();
    expect(dialog.getByText("Only Ed can read the memory searches of this session. An Admin cannot. Nothing was read.")).toBeInTheDocument();
    expect(urls.filter((u) => u.includes("/brain/queries"))).toEqual([]);
  });
});
