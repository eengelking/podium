// The lower-right corner is on EVERY console page (#1506, rule 14 of #1391; #1496): a notice never belongs to one page. The console above the route switch (Console.tsx, #1547)
// raises the group notices once and draws the one corner; a page drawn on its own, as here, makes that console itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FleetView } from "./FleetApp";
import { HistoryView } from "./HistoryView";
import { AdminView } from "./admin/AdminView";
import { fakeServer } from "./admin/fakeAdmin";
import { stateFrom } from "./testState";
import type { GroupNoticesApi, GroupNoticeView, RespondApi } from "./respondApi";

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", QuietSource);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const AT = new Date(2026, 11, 4, 8, 30).getTime();
const request: GroupNoticeView = {
  id: 1, groupId: 7, group: "design-1796385600000", action: "delete_requested", personName: null, byName: "Dana Whitlock", byAdmin: true, at: AT, kind: "admin", severity: "warning", closeOnly: false,
  detail: { approved: 1, of: 3, admins: 3, expiresAt: Date.UTC(2026, 11, 12) }, link: "Admin > Archived channels",
};
const owed = () => ({ read: vi.fn(async () => ({ ok: true as const, serverTime: AT, total: 1, notices: [request] })), acknowledge: vi.fn(async () => ({ ok: true as const })) }) satisfies GroupNoticesApi;
const respond = (me: unknown) => ({ me: vi.fn(async () => me), signIn: vi.fn(), signOut: vi.fn(), ask: vi.fn(), answer: vi.fn(), message: vi.fn(), discard: vi.fn() }) as unknown as RespondApi;
const ED = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: true };
const noFetch = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => (url.includes("/history?day=") ? new Response(JSON.stringify({ day: "2026-10-10", sessions: [], total: 0, page: 1, pageSize: 20 }), { status: 200 }) : new Response("{}", { status: 404 }))),
  );
/** The corner holds the notice exactly once, with its link to the request's own page. */
async function shown() {
  const notes = await screen.findAllByTestId("group-notice");
  expect(notes).toHaveLength(1);
  expect(document.querySelectorAll(".corner")).toHaveLength(1);
  expect(within(notes[0]!).getByRole("link", { name: "Review the request" })).toHaveAttribute("href", "#/admin/archived-channels");
}

describe("the corner notices show on every page", () => {
  it.each([
    ["the wall", {}],
    ["the board", { board: true }],
    ["My reporters", { myReporters: true }],
    ["My usage", { myUsage: true }],
    ["Chat", { chat: true }],
  ])("%s", async (_name, flags) => {
    noFetch();
    render(<FleetView state={stateFrom()} respondApi={respond(ED)} groupNoticesApi={owed()} {...flags} />);
    await shown();
  });

  it("History", async () => {
    noFetch();
    const a = owed();
    render(<HistoryView initialDay="2026-10-10" respondApi={respond(ED)} groupNoticesApi={a} />);
    await shown();
    // One mount for the page and its top bar, so one read.
    expect(a.read).toHaveBeenCalledTimes(1);
  });

  it("Admin, on its first page and on every tab it opens", async () => {
    const s = fakeServer({ unlocked: true, people: 0 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    const a = owed();
    render(<AdminView respondApi={respond(ED)} groupNoticesApi={a} />);
    const nav = within(await screen.findByRole("navigation", { name: "Admin sections" }));
    await shown();
    for (const tab of [/^Archived channels/, /^Settings/, /^Groups/]) {
      fireEvent.click(nav.getByRole("button", { name: tab }));
      await act(async () => {});
      await shown();
    }
    // One mount, one read: moving between tabs does not read again.
    expect(a.read).toHaveBeenCalledTimes(1);
  });

  it("Admin: Review the request opens Archived channels from any other tab", async () => {
    const s = fakeServer({ unlocked: true, people: 0 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    render(<AdminView respondApi={respond(ED)} groupNoticesApi={owed()} />);
    const nav = within(await screen.findByRole("navigation", { name: "Admin sections" }));
    fireEvent.click(nav.getByRole("button", { name: /^Settings/ }));
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    fireEvent.click(within(await screen.findByTestId("group-notice")).getByRole("link", { name: "Review the request" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Archived channels" })).toBeInTheDocument();
    window.location.hash = "";
  });

  it("Admin reads nothing for the admin secret, which has no person", async () => {
    fakeServer({ unlocked: true, people: 0 });
    const a = owed();
    render(<AdminView respondApi={respond({ enabled: true, signedIn: true, name: "Admin", id: null, admin: true })} groupNoticesApi={a} />);
    await screen.findByRole("navigation", { name: "Admin sections" });
    await act(async () => {});
    expect(a.read).not.toHaveBeenCalled();
    expect(screen.queryByTestId("group-notice")).toBeNull();
  });
});
