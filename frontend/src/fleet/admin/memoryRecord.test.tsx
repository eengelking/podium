// Admin > Memories > Memory record (#1433, #1403, mockup/podium-memory-notices.html view 5, mockup/podium-admin-memories.html "the record"): the Admin reads, deletes and purges and the join, read and leave alerts of every
// project in one table, the red line above it while an alert is shown, the quiet line with an X that hides it in this browser only after 30 days, the table that keeps every line, and a read again each time the stream's
// `access-notices` counter moves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminError, type AdminApi } from "./adminApi";
import type { BrainRecordRow } from "./brainAdmin";
import { MemoryRecordTab } from "./MemoryRecordTab";
import { initialState } from "../store";
import { SharedFleet } from "../useFleet";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const AT = new Date(2026, 11, 9, 14, 13).getTime();
const alert = (id: number, over: Record<string, unknown> = {}) => ({
  id, t: AT - id * 60_000, projectId: 3, projectName: "podium", byName: "Dana", head: `Dana (an Admin) <b>${id}</b> joined, read and left.`, rest: "This sequence avoids the normal read notice.", active: true, ...over,
});
const read = (over: Partial<BrainRecordRow> = {}): BrainRecordRow => ({
  what: "read", scope: "person", aboutId: 7, about: "Sam", admin: "Priya", at: AT - 30_000, endedAt: AT - 20_000, text: "Priya (an Admin) read your memories", told: ["Sam"], toldMore: 0, ...over,
});
function server(alerts: ReturnType<typeof alert>[], rows: BrainRecordRow[] = [], totals: { alerts?: number; record?: number } = {}) {
  const calls: string[] = [];
  const api = (async (_m: string, path: string) => {
    calls.push(path);
    if (path.startsWith("/brain/record")) return { ok: true, total: totals.record ?? rows.length, page: 1, pageSize: 25, show: "all", rows };
    return { ok: true, serverTime: AT, total: totals.alerts ?? alerts.length, page: 1, pageSize: 25, rows: alerts };
  }) as unknown as AdminApi;
  return { api, calls };
}
const noop = () => undefined;
const table = () => screen.findByRole("table", { name: "Memory record" });

describe("Admin > Memory record", () => {
  it("lists reads, deletes and alerts together, newest first, with who, what, about and who was told, as text", async () => {
    const { api, calls } = server(
      [alert(1), alert(2, { projectName: "garden-api", byName: "Priya" })],
      [read(), read({ what: "delete", scope: "project", about: "garden-api", admin: "Dana", at: AT - 3_600_000, text: "Dana (an Admin) deleted a memory of garden-api, not being a member. Reason: stale", told: ["Ed", "Kim"], toldMore: 2 })],
    );
    const onCount = vi.fn();
    render(<MemoryRecordTab api={api} onCount={onCount} onLocked={noop} />);
    const t = await table();
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Who", "What happened", "About", "Told"]);
    expect(within(t).getByText("Dana (an Admin) <b>1</b> joined, read and left.")).toBeInTheDocument();
    const rows = within(t).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(4);
    // Newest first: the alerts at a minute and two, the read at 30 seconds, the delete an hour back.
    expect(within(rows[0]!).getByText("Priya (an Admin) read your memories")).toBeInTheDocument();
    expect(within(rows[3]!).getByText("Ed, Kim and 2 more")).toBeInTheDocument();
    expect(onCount).toHaveBeenCalledWith(4);
    expect(calls).toContain("/brain/access-alerts?page=1&pageSize=100");
    expect(calls).toContain("/brain/record?show=all&page=1&pageSize=100");
    expect(screen.getByText("Showing 1 to 4 of 4")).toBeInTheDocument();
  });

  it("draws the alert as a red line with no X while it is shown, and the older ones as quiet lines with an X that hides them here", async () => {
    const { api } = server([alert(1), alert(2, { active: false }), alert(3, { active: false })]);
    render(<MemoryRecordTab api={api} onCount={noop} onLocked={noop} />);
    await table();
    const red = screen.getByTestId("record-alert-line");
    expect(red).toHaveClass("crit");
    expect(within(red).queryByRole("button")).toBeNull();
    const quiet = screen.getAllByTestId("record-line");
    expect(quiet).toHaveLength(2);
    expect(quiet[0]).not.toHaveClass("crit");
    fireEvent.click(within(quiet[0]!).getByRole("button", { name: /Close notice: podium/ }));
    expect(screen.getAllByTestId("record-line")).toHaveLength(1);
    // The table keeps every line: the X hides the line in this browser, nothing else.
    expect(within(await table()).getAllByRole("row")).toHaveLength(4);
  });

  it("says what is empty, and pages with the Admin pager once a kind is chosen", async () => {
    const empty = server([]);
    const r = render(<MemoryRecordTab api={empty.api} onCount={noop} onLocked={noop} />);
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    r.unmount();
    const { api, calls } = server([], [read()], { record: 60 });
    render(<MemoryRecordTab api={api} onCount={noop} onLocked={noop} />);
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Reads" }));
    await table();
    expect(calls[calls.length - 1]).toBe("/brain/record?show=reads&page=1&pageSize=25");
    expect(screen.getByText("Showing 1 to 25 of 60")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await table();
    expect(calls[calls.length - 1]).toBe("/brain/record?show=reads&page=2&pageSize=25");
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await table();
    expect(calls[calls.length - 1]).toBe("/brain/record?show=reads&page=1&pageSize=50");
  });

  it("shows the alerts alone when asked, reading no record, and says when a merged list is cut", async () => {
    const big = server([alert(1)], [read()], { alerts: 140, record: 130 });
    render(<MemoryRecordTab api={big.api} onCount={noop} onLocked={noop} />);
    await table();
    expect(screen.getByText(/The newest 100 of each kind are listed here/)).toBeInTheDocument();
    cleanup();
    const only = server([alert(1)], [read()]);
    render(<MemoryRecordTab api={only.api} onCount={noop} onLocked={noop} />);
    await table();
    only.calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Deletes and purges" }));
    await table();
    expect(only.calls[only.calls.length - 1]).toBe("/brain/record?show=deletes&page=1&pageSize=25");
    fireEvent.click(screen.getByRole("button", { name: "Join, read and leave" }));
    await table();
    expect(only.calls[only.calls.length - 1]).toBe("/brain/access-alerts?page=1&pageSize=25");
    expect(within(await table()).getAllByRole("row")).toHaveLength(2);
  });

  it("reads again when the stream's counter moves, and says when it cannot read", async () => {
    const { api, calls } = server([alert(1)]);
    const view = (rev: number) => (
      <SharedFleet.Provider value={{ ...initialState, accessNoticesRev: rev }}>
        <MemoryRecordTab api={api} onCount={noop} onLocked={noop} />
      </SharedFleet.Provider>
    );
    const r = render(view(0));
    await table();
    const before = calls.length;
    r.rerender(view(1));
    await act(async () => void (await Promise.resolve()));
    expect(calls.length).toBe(before + 2);
    cleanup();
    const bad = (async () => {
      throw new AdminError(500, "down");
    }) as unknown as AdminApi;
    render(<MemoryRecordTab api={bad} onCount={noop} onLocked={noop} />);
    expect(await screen.findByText(/Could not load the memory record \(down\)/)).toBeInTheDocument();
  });
});
