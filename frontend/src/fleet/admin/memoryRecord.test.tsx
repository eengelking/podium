// Admin > Memories > Memory record (#1433, mockup/podium-memory-notices.html view 5): the join, read and leave alerts of every project, the red line above the table while one is an alert, the quiet
// line with an X that hides it in this browser only after 30 days, the table that keeps every line, and a read again each time the stream's `access-notices` counter moves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminError, type AdminApi } from "./adminApi";
import { MemoryRecordTab } from "./MemoryRecordTab";
import { initialState } from "../store";
import { SharedFleet } from "../useFleet";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const AT = new Date(2026, 11, 9, 14, 13).getTime();
const alert = (id: number, over: Record<string, unknown> = {}) => ({
  id, t: AT - id * 60_000, projectId: 3, projectName: "podium", byName: "Dana", head: `Dana (an Admin) <b>${id}</b> joined, read and left.`, rest: "This sequence avoids the normal read notice.", active: true, ...over,
});
function server(rows: ReturnType<typeof alert>[], total = rows.length) {
  const calls: string[] = [];
  const api = (async (_m: string, path: string) => {
    calls.push(path);
    return { ok: true, serverTime: AT, total, page: 1, pageSize: 25, rows };
  }) as unknown as AdminApi;
  return { api, calls };
}
const noop = () => undefined;

describe("Admin > Memory record", () => {
  it("lists each alert with who, which project and what happened, as text, and counts them", async () => {
    const { api, calls } = server([alert(1), alert(2, { projectName: "garden-api", byName: "Priya" })]);
    const onCount = vi.fn();
    render(<MemoryRecordTab api={api} onCount={onCount} onLocked={noop} />);
    const t = await screen.findByRole("table", { name: "Memory record" });
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Who", "Project", "What happened"]);
    expect(within(t).getByText("Dana (an Admin) <b>1</b> joined, read and left.")).toBeInTheDocument();
    expect(within(t).getByText("garden-api")).toBeInTheDocument();
    expect(onCount).toHaveBeenCalledWith(2);
    expect(calls[0]).toBe("/brain/access-alerts?page=1&pageSize=25");
    expect(screen.getByText("Showing 1 to 2 of 2")).toBeInTheDocument();
  });

  it("draws the alert as a red line with no X while it is shown, and the older ones as quiet lines with an X that hides them here", async () => {
    const { api } = server([alert(1), alert(2, { active: false }), alert(3, { active: false })]);
    render(<MemoryRecordTab api={api} onCount={noop} onLocked={noop} />);
    await screen.findByRole("table", { name: "Memory record" });
    const red = screen.getByTestId("record-alert-line");
    expect(red).toHaveClass("crit");
    expect(within(red).queryByRole("button")).toBeNull();
    const quiet = screen.getAllByTestId("record-line");
    expect(quiet).toHaveLength(2);
    expect(quiet[0]).not.toHaveClass("crit");
    fireEvent.click(within(quiet[0]!).getByRole("button", { name: /Close notice: podium/ }));
    expect(screen.getAllByTestId("record-line")).toHaveLength(1);
    // The table keeps every line: the X hides the line in this browser, nothing else.
    expect(within(screen.getByRole("table", { name: "Memory record" })).getAllByRole("row")).toHaveLength(4);
  });

  it("says what is empty, and pages with the Admin pager", async () => {
    const empty = server([]);
    const r = render(<MemoryRecordTab api={empty.api} onCount={noop} onLocked={noop} />);
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    r.unmount();
    const { api, calls } = server([alert(1)], 60);
    render(<MemoryRecordTab api={api} onCount={noop} onLocked={noop} />);
    await screen.findByRole("table", { name: "Memory record" });
    expect(screen.getByText("Showing 1 to 25 of 60")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("table", { name: "Memory record" });
    expect(calls[calls.length - 1]).toBe("/brain/access-alerts?page=2&pageSize=25");
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await screen.findByRole("table", { name: "Memory record" });
    expect(calls[calls.length - 1]).toBe("/brain/access-alerts?page=1&pageSize=50");
  });

  it("reads again when the stream's counter moves, and says when it cannot read", async () => {
    const { api, calls } = server([alert(1)]);
    const view = (rev: number) => (
      <SharedFleet.Provider value={{ ...initialState, accessNoticesRev: rev }}>
        <MemoryRecordTab api={api} onCount={noop} onLocked={noop} />
      </SharedFleet.Provider>
    );
    const r = render(view(0));
    await screen.findByRole("table", { name: "Memory record" });
    const before = calls.length;
    r.rerender(view(1));
    await act(async () => void (await Promise.resolve()));
    expect(calls.length).toBe(before + 1);
    cleanup();
    const bad = (async () => {
      throw new AdminError(500, "down");
    }) as unknown as AdminApi;
    render(<MemoryRecordTab api={bad} onCount={noop} onLocked={noop} />);
    expect(await screen.findByText(/Could not load the memory record \(down\)/)).toBeInTheDocument();
  });
});
