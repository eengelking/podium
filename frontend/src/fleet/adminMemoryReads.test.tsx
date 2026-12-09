// An Admin's read of a project memory or of a session shown project memory, in the lower-right notice (#1433, view 6): Critical with no X while live, then the severity the server chose with an X that
// hides it in this browser only. Text is drawn as text.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AdminMemoryReadNotices, type AdminMemoryReadView } from "./AdminMemoryReads";
import { NoticeCorner } from "./components/NoticeCorner";
import { resetNoticeBoard, setListOpen } from "./components/noticeStore";

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  resetNoticeBoard();
  setListOpen(false);
});

const AT = 1_800_000_000_000;
const r = (key: string, over: Partial<AdminMemoryReadView> = {}): AdminMemoryReadView => ({ key, at: AT, severity: "info", live: false, until: null, text: "Dana (an Admin, not a member) read podium's memory log.", rest: null, ...over });
const page = (reads: AdminMemoryReadView[], now = AT) => (
  <>
    <AdminMemoryReadNotices reads={reads} now={now} />
    <NoticeCorner />
  </>
);
const list = () => {
  act(() => setListOpen(true));
  return within(screen.getByRole("dialog"));
};

describe("an Admin's read of project memory (#1433, view 6)", () => {
  it("is Critical with the stays line and no X while it is live, and goes at its deadline", () => {
    const live = r("a", { live: true, until: AT + 30_000, text: "Dana (an Admin, not a member) is reading the list of podium's memories.", rest: "The notice clears about 30 seconds after Dana stops." });
    const v = render(page([live]));
    const n = list().getByTestId("admin-memory-read-live");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(within(n).getByText(/is reading the list of podium/).tagName).toBe("B");
    expect(n).toHaveTextContent("The notice clears about 30 seconds after Dana stops.");
    expect(within(n).getByText("It cannot be dismissed while the read is live.")).toBeInTheDocument();
    expect(within(n).queryByRole("button")).toBeNull();
    v.rerender(page([live], AT + 30_001));
    expect(screen.queryByTestId("admin-memory-read-live")).toBeNull();
  });

  it("keeps a live read with no deadline until the server stops sending it", () => {
    render(page([r("a", { live: true })], AT + 999_999_999));
    expect(list().getByTestId("admin-memory-read-live")).toBeInTheDocument();
  });

  it("is the severity the server chose once it ended, with an X that hides it in this browser only", () => {
    render(page([r("i"), r("w", { severity: "warning", text: "Dana deleted <b>a memory</b>." }), r("c", { severity: "critical", text: "Dana purged a memory." })]));
    const l = list();
    expect(l.getAllByTestId("admin-memory-read").map((n) => n.getAttribute("data-severity"))).toEqual(["crit", "warn", "info"]);
    expect(l.getByText("Dana deleted <b>a memory</b>.")).toBeInTheDocument();
    fireEvent.click(l.getByRole("button", { name: /Close notice: Dana purged a memory\./ }));
    expect(l.queryByText("Dana purged a memory.")).toBeNull();
    expect(JSON.parse(localStorage.getItem("podium.sessionreads.dismissed")!)).toEqual(["admin-memory-read|c"]);
  });
});
