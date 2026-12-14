// The notices of a pin removed (#1036), in the lower-right corner: a warning when an Admin removed your pin, information for the others, one per removal, acknowledged on dismiss and read
// again when the chat signal moves.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, act, within } from "@testing-library/react";
import { PinNotices } from "./PinNotices";
import { NoticeCorner } from "./components/NoticeCorner";
import type { ChatApi, PinNoticeView } from "./chatData";

afterEach(cleanup);

const T = Date.UTC(2026, 11, 11, 9, 30);
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

const notice = (id: number, over: Partial<PinNoticeView> = {}): PinNoticeView => ({
  id,
  thread: "group",
  messageId: `m${id}`,
  where: "My group",
  byName: "Dana",
  byAdmin: true,
  yours: true,
  severity: "warning",
  text: `Dana (an Admin) removed your pin of a message in My group (${id}).`,
  at: T + id,
  ...over,
});

function fake(start: PinNoticeView[]) {
  let owed = [...start];
  const pinNotices = vi.fn(async () => ({ ok: true as const, serverTime: T, total: owed.length, notices: [...owed] }));
  const acknowledgePinNotice = vi.fn(async (id: number) => {
    owed = owed.filter((n) => n.id !== id);
    return { ok: true as const };
  });
  return { api: { pinNotices, acknowledgePinNotice } as unknown as ChatApi, pinNotices, acknowledgePinNotice, add: (n: PinNoticeView) => (owed = [...owed, n]) };
}

const page = (api: ChatApi, rev = 0, on = true) => (
  <div className="podium">
    <PinNotices api={api} on={on} rev={rev} />
    <NoticeCorner />
  </div>
);

describe("PinNotices", () => {
  it("raises a warning in the corner, in the server's words, when an Admin removed your pin", async () => {
    const f = fake([notice(1)]);
    render(page(f.api));
    await flush();
    const n = screen.getByTestId("pin-notice");
    expect(n).toHaveTextContent("Dana (an Admin) removed your pin of a message in My group (1).");
    expect(n.closest(".cnote")).toHaveClass("warn");
  });

  it("is information when the pin was not yours", async () => {
    const f = fake([notice(2, { yours: false, severity: "info", text: "Dana (an Admin) removed a pin in My group." })]);
    render(page(f.api));
    await flush();
    expect(screen.getByTestId("pin-notice").closest(".cnote")).toHaveClass("info");
  });

  it("acknowledges on dismiss, by its id, and does not come back", async () => {
    const f = fake([notice(1)]);
    render(page(f.api));
    await flush();
    fireEvent.click(within(screen.getByTestId("pin-notice").closest(".cnote") as HTMLElement).getByRole("button", { name: /^Acknowledge/ }));
    await flush();
    expect(f.acknowledgePinNotice).toHaveBeenCalledWith(1);
    expect(screen.queryByTestId("pin-notice")).toBeNull();
  });

  it("reads again when the chat signal moves, never on its own, and shows one notice for each removal", async () => {
    const f = fake([notice(1)]);
    const r = render(page(f.api, 0));
    await flush();
    expect(f.pinNotices).toHaveBeenCalledTimes(1);
    f.add(notice(2));
    r.rerender(page(f.api, 1));
    await flush();
    expect(f.pinNotices).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("notice-pager")).toHaveTextContent(/\d of 2/);
  });

  it("reads nothing while it is off, and a failed read is never a notice", async () => {
    const f = fake([notice(1)]);
    render(page(f.api, 0, false));
    await flush();
    expect(f.pinNotices).not.toHaveBeenCalled();
    cleanup();
    const broken = { pinNotices: vi.fn(async () => Promise.reject(new Error("offline"))), acknowledgePinNotice: vi.fn() } as unknown as ChatApi;
    render(page(broken));
    await flush();
    expect(screen.queryByTestId("pin-notice")).toBeNull();
  });
});
