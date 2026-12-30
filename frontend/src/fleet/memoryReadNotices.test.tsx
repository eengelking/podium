// What Admins do to a person's own memories, told in the lower-right notice (#1403, mockup/podium-memory-notices.html): an Admin reading them now is Critical with no X and clears when the read lapses, a read that ended is
// Info with an X that tells the server, a delete or a purge is Critical until the person closes it, Admins reading at once are one notice, and the console reads again when the stream's counter moves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NoticeCorner } from "./components/NoticeCorner";
import { resetNoticeBoard, setListOpen } from "./components/noticeStore";
import { MemoryReadNotices } from "./MemoryReadNotices";
import type { MemoryActNotice, MemoryNoticesApi, MemoryReadNotice } from "./respondApi";

const AT = new Date(2026, 11, 9, 14, 0).getTime();

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
  setListOpen(false);
  vi.useRealTimers();
});

const live = (over: Partial<MemoryReadNotice> = {}): MemoryReadNotice => ({ thread: "pmr:7", admin: "Dana", startedAt: AT - 60_000, until: AT + 30_000, endedAt: AT - 5_000, severity: "critical", text: "Dana (an Admin) is reading your memories.", ...over });
const ended = (over: Partial<MemoryReadNotice> = {}): MemoryReadNotice => ({ thread: "pmr:7", admin: "Dana", startedAt: AT - 600_000, until: AT - 300_000, endedAt: AT - 300_000, severity: "info", text: "Dana (an Admin) read your memories.", ...over });
const act1 = (over: Partial<MemoryActNotice> = {}): MemoryActNotice => ({ id: `${AT}:Dana`, kind: "memory_deleted", admin: "Dana", at: AT - 1_000, severity: "critical", thread: "mact:7", text: "Dana (an Admin) deleted one of your memories. Reason: it was stale.", ...over });

function api(over: { live?: MemoryReadNotice[]; ended?: MemoryReadNotice[]; acts?: MemoryActNotice[] } = {}) {
  const held = { live: over.live ?? [], ended: over.ended ?? [], acts: over.acts ?? [] };
  return {
    read: vi.fn(async () => ({ ok: true as const, serverTime: Date.now(), ...held })),
    seen: vi.fn(async () => ({ ok: true as const })),
    held,
  } satisfies MemoryNoticesApi & { held: typeof held };
}
function Page({ a, on = true, rev = 0 }: { a: MemoryNoticesApi; on?: boolean; rev?: number }) {
  return (
    <>
      <MemoryReadNotices api={a} on={on} rev={rev} />
      <NoticeCorner />
    </>
  );
}
const flush = () => act(async () => void (await Promise.resolve()));
const open = async (a: MemoryNoticesApi, rev = 0) => {
  vi.setSystemTime(AT);
  const r = render(<Page a={a} rev={rev} />);
  await flush();
  return r;
};
const list = () => {
  act(() => setListOpen(true));
  return within(screen.getByRole("dialog"));
};

describe("an Admin reading a person's memories (#1403)", () => {
  it("is Critical while the read is live, with the stays line, a link to My memories and an X that only puts it away", async () => {
    await open(api({ live: [live()] }));
    const n = list().getByTestId("memory-read-live");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(within(n).getByText("Dana (an Admin) is reading your memories.").tagName).toBe("B");
    expect(n).toHaveTextContent("The notice clears about 30 seconds after Dana stops.");
    expect(within(n).getByText("It stays in the list while the read is live.")).toBeInTheDocument();
    expect(within(n).getByRole("link", { name: "Open My memories" })).toHaveAttribute("href", "#/me/memories");
    // Its X only puts the popup away: a live read stays listed and counted until it ends (#1657).
    expect(within(n).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^Close notice: /)]);
  });

  it("makes one notice of Admins reading at once, and clears when the read lapses, reading again for what was left", async () => {
    const a = api({ live: [live(), live({ admin: "Priya", text: "Priya (an Admin) is reading your memories." })] });
    await open(a);
    const n = screen.getByTestId("memory-read-live");
    expect(n).toHaveTextContent("Dana (an Admin) and Priya (an Admin) are reading your memories. The notice clears about 30 seconds after the last stops.");
    a.held.live = [];
    a.held.ended = [ended({ admin: "Priya", text: "Priya (an Admin) read your memories." })];
    await act(async () => {
      vi.setSystemTime(AT + 31_000);
      vi.advanceTimersByTime(31_000);
    });
    expect(screen.queryByTestId("memory-read-live")).toBeNull();
    expect(screen.getByTestId("memory-read-ended")).toHaveTextContent("Priya (an Admin) read your memories.");
  });

  it("is an Info notice with an X once the read has ended, and the X tells the server and hides it here", async () => {
    const a = api({ ended: [ended()] });
    await open(a);
    const n = list().getByTestId("memory-read-ended");
    expect(n).toHaveAttribute("data-severity", "info");
    fireEvent.click(within(n).getByRole("button", { name: /Close notice: Dana \(an Admin\) read your memories/ }));
    expect(a.seen).toHaveBeenCalledWith({ thread: "pmr:7", admin: "Dana", startedAt: AT - 600_000 });
    expect(list().queryByTestId("memory-read-ended")).toBeNull();
    await flush();
  });

  it("does not draw the ended notice while the same Admin reads again, and keeps a close the server did not take", async () => {
    const a = api({ live: [live()], ended: [ended()] });
    await open(a);
    expect(list().queryByTestId("memory-read-ended")).toBeNull();
    cleanup();
    resetNoticeBoard();
    const b = api({ ended: [ended()] });
    b.seen.mockRejectedValue(new Error("down"));
    await open(b);
    fireEvent.click(list().getByRole("button", { name: /Close notice/ }));
    await flush();
    expect(list().queryByTestId("memory-read-ended")).toBeNull();
  });
});

describe("an Admin's delete or purge of a person's memory (#1403)", () => {
  it("is Critical with an X, the Admin's words as text, and a link to Recently deleted for a delete", async () => {
    const a = api({ acts: [act1()] });
    await open(a);
    const n = list().getByTestId("memory-act");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(n).toHaveTextContent("Dana (an Admin) deleted one of your memories. Reason: it was stale.");
    expect(within(n).getByRole("link", { name: "Open Recently deleted" })).toHaveAttribute("href", "#/me/memories/trash");
    fireEvent.click(within(n).getByRole("button", { name: /Close notice/ }));
    expect(a.seen).toHaveBeenCalledWith({ thread: "mact:7", admin: "Dana", startedAt: AT - 1_000 });
    expect(list().queryByTestId("memory-act")).toBeNull();
    await flush();
  });

  it("has no link to Recently deleted for a purge, which cannot be restored", async () => {
    await open(api({ acts: [act1({ kind: "memory_purged", text: "Dana (an Admin) purged one of your memories, with every copy, for an exposed secret. Reason: a key." })] }));
    const n = list().getByTestId("memory-act");
    expect(n).toHaveTextContent("purged one of your memories");
    expect(within(n).queryByRole("link")).toBeNull();
  });
});

describe("reading what Admins did", () => {
  it("reads again each time the stream's counter moves, and is silent for no one signed in", async () => {
    const a = api({ acts: [act1()] });
    const r = await open(a, 0);
    expect(a.read).toHaveBeenCalledTimes(1);
    r.rerender(<Page a={a} rev={1} />);
    await flush();
    expect(a.read).toHaveBeenCalledTimes(2);
    r.rerender(<Page a={a} on={false} rev={1} />);
    await flush();
    expect(screen.queryByTestId("memory-act")).toBeNull();
    expect(a.read).toHaveBeenCalledTimes(2);
  });

  it("keeps what it holds when a read fails, and takes a server that sends none of the lists", async () => {
    const a = api({ acts: [act1()] });
    const r = await open(a);
    a.read.mockRejectedValue(new Error("down"));
    r.rerender(<Page a={a} rev={1} />);
    await flush();
    expect(screen.getByTestId("memory-act")).toBeInTheDocument();
    cleanup();
    resetNoticeBoard();
    const old = { read: vi.fn(async () => ({ ok: true as const, serverTime: Date.now() }) as never), seen: vi.fn() } as unknown as MemoryNoticesApi;
    await open(old);
    expect(screen.queryByTestId("memory-act")).toBeNull();
  });
});

describe("a name seen beside a full read (#1850)", () => {
  const seen = (over: Partial<MemoryReadNotice> = {}) => live({ thread: "pmr:7:name", text: "Dana (an Admin) saw the name of one of your memories.", ...over });

  it("keeps a full read and a name seen as two notices, each naming its Admins, so neither hides the other", async () => {
    await open(api({ live: [seen(), live({ admin: "Priya", text: "Priya (an Admin) is reading your memories." }), seen({ admin: "Kim", text: "Kim (an Admin) saw the name of one of your memories." }), live()] }));
    const texts = list().getAllByTestId("memory-read-live").map((n) => n.querySelector("b")!.textContent).sort();
    expect(texts).toEqual(["Dana (an Admin) and Kim (an Admin) saw the name of one of your memories.", "Priya (an Admin) and Dana (an Admin) are reading your memories."]);
  });
});
