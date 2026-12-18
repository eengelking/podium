// The lower-right notices of an access change, the join, read and leave alert and an Admin's read of a group channel (#1433, mockup/podium-memory-notices.html views 3, 4 and 7):
// the server's words drawn as text, the severity it chose, the X that hides one in this browser only, no X on the alert or on a live read, and each ending at its deadline.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { AccessNotices, combineReads, useClockAt } from "./AccessNotices";
import { NoticeCorner } from "./components/NoticeCorner";
import { resetNoticeBoard, setListOpen } from "./components/noticeStore";
import { accessNoticesApi, type AccessAlertView, type AccessNoticeView, type AccessNoticesApi, type GroupChannelReadEnded, type GroupChannelReadLive, type ProjectReadView } from "./respondApi";

const AT = new Date(2026, 11, 9, 14, 0).getTime();

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
  setListOpen(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const note = (id: number, over: Partial<AccessNoticeView> = {}): AccessNoticeView => ({
  id, ids: [id], at: AT, action: "added", kind: "maintainer", severity: "info", projectId: 3, project: "podium", groupId: 4, group: "platform", person: null, by: "Dana (an Admin)", byAdmin: true,
  affected: 2, kept: 0, keepsName: null, text: `Dana (an Admin) added the platform group to podium. Its 2 people can read its memories.`, acknowledge: null, ...over,
});
const alert = (id: number, over: Partial<AccessAlertView> = {}): AccessAlertView => ({
  id, at: AT, kind: "maintainer", severity: "critical", project: "podium", projectId: 3, person: "Dana", by: "Dana", via: "self", group: "platform", gainedAt: AT - 660_000, reads: 1, memories: 4,
  head: "Dana (an Admin) added themselves to the platform group, read 4 memories, and left 11 minutes later.", rest: "This sequence avoids the normal read notice.", text: "x", stays: "Stays for 30 days. It cannot be dismissed.", dismissible: false, until: AT + 30 * 86_400_000, ...over,
});
const live = (over: Partial<GroupChannelReadLive> = {}): GroupChannelReadLive => ({ groupId: 4, group: "platform", admin: "Dana", since: AT - 60_000, until: AT + 30_000, severity: "critical", text: "Dana (an Admin) is reading the channel platform.", ...over });
const ended = (over: Partial<GroupChannelReadEnded> = {}): GroupChannelReadEnded => ({ groupId: 4, group: "platform", admin: "Dana", startedAt: AT - 600_000, endedAt: AT - 300_000, severity: "info", text: "Dana (an Admin) read the channel platform on Dec 9 at 2:02 PM.", ...over });

const pread = (over: Partial<ProjectReadView> = {}): ProjectReadView => ({ thread: "pmem:3:log", projectId: 3, project: "shop", admin: "Root", startedAt: AT - 60_000, until: AT + 30_000, endedAt: AT - 30_000, severity: "critical", text: "Root (an Admin, not a member) is reading shop’s memory log.", ...over });

function api(over: { notices?: AccessNoticeView[]; alerts?: AccessAlertView[]; live?: GroupChannelReadLive[]; ended?: GroupChannelReadEnded[]; plive?: ProjectReadView[]; pended?: ProjectReadView[]; noProjectReads?: boolean } = {}) {
  const held = { notices: over.notices ?? [], alerts: over.alerts ?? [], live: over.live ?? [], ended: over.ended ?? [], plive: over.plive ?? [], pended: over.pended ?? [] };
  return {
    read: vi.fn(async () => ({ ok: true as const, serverTime: Date.now(), notices: held.notices, alerts: held.alerts, ...(over.noProjectReads ? {} : { projectReads: { live: held.plive, ended: held.pended } }) })),
    projectSeen: vi.fn(async () => ({ ok: true as const })),
    channelReads: vi.fn(async () => ({ ok: true as const, serverTime: Date.now(), live: held.live, ended: held.ended })),
    seen: vi.fn(async () => ({ ok: true as const })),
    acknowledge: vi.fn(async () => ({ ok: true as const })),
    record: vi.fn(),
    held,
  } satisfies AccessNoticesApi & { held: typeof held };
}
function Page({ a, on = true, rev = 0 }: { a: AccessNoticesApi; on?: boolean; rev?: number }) {
  return (
    <>
      <AccessNotices api={a} on={on} rev={rev} />
      <NoticeCorner />
    </>
  );
}
const flush = () => act(async () => void (await Promise.resolve()));
const open = async (a: AccessNoticesApi, rev = 0) => {
  vi.setSystemTime(AT);
  const r = render(<Page a={a} rev={rev} />);
  await flush();
  return r;
};
const list = () => {
  act(() => setListOpen(true));
  return within(screen.getByRole("dialog"));
};

describe("an access notice (#1433)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("is the server's sentence as text, in the severity it chose, with an X that hides it in this browser only", async () => {
    const a = api({ notices: [note(1, { severity: "warning", text: "<b>Dana</b> removed the platform group from podium." }), note(2, { severity: "critical", kind: "person", text: "You were removed." })] });
    await open(a);
    const l = list();
    expect(l.getAllByTestId("access-notice").map((n) => n.getAttribute("data-severity"))).toEqual(["crit", "warn"]);
    expect(l.getByText("<b>Dana</b> removed the platform group from podium.")).toBeInTheDocument();
    fireEvent.click(l.getByRole("button", { name: "Close notice: You were removed." }));
    expect(l.queryByText("You were removed.")).toBeNull();
    expect(a.acknowledge).not.toHaveBeenCalled();
    expect(a.seen).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("podium.sessionreads.dismissed")!)).toEqual(["access|2"]);
  });

  it("is one notice for a removal from a group with a channel: its X hides what it stands for and closes the group notice", async () => {
    const a = api({ notices: [note(5, { ids: [5, 6], severity: "critical", acknowledge: 42, text: "Dana (an Admin) removed you from platform." })] });
    await open(a);
    const l = list();
    expect(l.getAllByTestId("access-notice")).toHaveLength(1);
    fireEvent.click(l.getByRole("button", { name: /Close notice: Dana/ }));
    expect(a.acknowledge).toHaveBeenCalledWith(42);
    expect(JSON.parse(localStorage.getItem("podium.sessionreads.dismissed")!)).toEqual(expect.arrayContaining(["access|5", "access|6"]));
  });

  it("stays hidden when the group notice cannot be closed, and reads again when the stream's counter moves", async () => {
    const a = api({ notices: [note(5, { acknowledge: 9 })] });
    a.acknowledge.mockRejectedValueOnce(new Error("down"));
    const r = await open(a);
    fireEvent.click(list().getByRole("button", { name: /Close notice/ }));
    await flush();
    expect(list().queryByTestId("access-notice")).toBeNull();
    a.held.notices = [note(5, { acknowledge: 9 }), note(7, { text: "A later one." })];
    r.rerender(<Page a={a} rev={1} />);
    await flush();
    expect(a.read).toHaveBeenCalledTimes(2);
    expect(list().getAllByTestId("access-notice")).toHaveLength(1);
    expect(list().getByText("A later one.")).toBeInTheDocument();
  });

  it("draws nothing off, and nothing when a read fails: an error is never a notice", async () => {
    const a = api({ notices: [note(1)] });
    const r = render(<Page a={a} on={false} />);
    await flush();
    expect(a.read).not.toHaveBeenCalled();
    cleanup();
    const bad = api();
    bad.read.mockRejectedValue(new Error("down"));
    bad.channelReads.mockRejectedValue(new Error("down"));
    render(<Page a={bad} />);
    await flush();
    expect(screen.queryByTestId("access-notice")).toBeNull();
    r.unmount();
  });

  it("keeps the other feed's notices when one read fails", async () => {
    const a = api({ live: [live()] });
    a.read.mockRejectedValue(new Error("down"));
    await open(a);
    expect(list().getByTestId("group-read-live")).toBeInTheDocument();
  });
});

describe("the join, read and leave alert (#1433, decision A)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("is Critical with its head in bold, the stays line, and an X but no Acknowledge", async () => {
    await open(api({ alerts: [alert(1)] }));
    const n = list().getByTestId("access-alert");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(within(n).getByText(/added themselves to the platform group/).tagName).toBe("B");
    expect(n).toHaveTextContent("This sequence avoids the normal read notice.");
    expect(within(n).getByText("Stays for 30 days. It cannot be dismissed.")).toBeInTheDocument();
    // Its X only puts the popup away: a live read stays listed and counted until it ends (#1657).
    expect(within(n).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^Close notice: /)]);
  });

  it("goes at its deadline without another signal, and a notice that was already past is never drawn", async () => {
    const a = api({ alerts: [alert(1, { until: AT + 1000 }), alert(2, { until: AT - 1 })] });
    await open(a);
    expect(list().getAllByTestId("access-alert")).toHaveLength(1);
    await act(async () => {
      vi.setSystemTime(AT + 2000);
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByTestId("access-alert")).toBeNull();
    // The deadline passing reads again, so what the server stopped sending is gone for good.
    expect(a.read).toHaveBeenCalledTimes(2);
  });

  it("waits for a deadline 30 days away in steps, never in one timer a browser would fire at once", async () => {
    const a = api({ alerts: [alert(1, { until: AT + 30 * 86_400_000 })] });
    const set = vi.spyOn(globalThis, "setTimeout");
    await open(a);
    expect(Math.max(...set.mock.calls.map((c) => Number(c[1] ?? 0)))).toBeLessThanOrEqual(3_600_000);
    await act(async () => {
      vi.setSystemTime(AT + 3_600_010);
      vi.advanceTimersByTime(3_600_010);
    });
    expect(screen.getByTestId("access-alert")).toBeInTheDocument();
    expect(a.read).toHaveBeenCalledTimes(1);
  });

  it("uses the server's clock for its deadline, not this browser's", async () => {
    const a = api({ alerts: [alert(1, { until: AT + 5000 })] });
    a.read.mockResolvedValue({ ok: true, serverTime: AT + 10_000, notices: [], alerts: [alert(1, { until: AT + 5000 })] });
    await open(a);
    expect(screen.queryByTestId("access-alert")).toBeNull();
  });
});

describe("an Admin's read of a group channel (#1433, decision B1)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("is Critical while the read is live, with the stays line, Open the channel and an X that only puts it away", async () => {
    await open(api({ live: [live()] }));
    const n = list().getByTestId("group-read-live");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(within(n).getByText("Dana (an Admin) is reading the channel platform.").tagName).toBe("B");
    expect(n).toHaveTextContent("Everyone in it is told while an Admin reads. The notice clears about 30 seconds after Dana stops.");
    expect(within(n).getByText("It cannot be dismissed while the read is live.")).toBeInTheDocument();
    expect(within(n).getByRole("link", { name: "Open the channel" })).toHaveAttribute("href", "#/chat");
    // Its X only puts the popup away: a live read stays listed and counted until it ends (#1657).
    expect(within(n).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^Close notice: /)]);
  });

  it("names the Admin secret as the Admin, and clears when the read lapses, reading again for what was left", async () => {
    const a = api({ live: [live({ admin: "Admin" })] });
    await open(a);
    expect(screen.getByTestId("group-read-live")).toHaveTextContent("30 seconds after the Admin stops.");
    a.held.live = [];
    a.held.ended = [ended({ admin: "Admin", text: "Admin read the channel platform on Dec 9 at 2:02 PM." })];
    await act(async () => {
      vi.setSystemTime(AT + 31_000);
      vi.advanceTimersByTime(31_000);
    });
    expect(screen.queryByTestId("group-read-live")).toBeNull();
    expect(screen.getByTestId("group-read-ended")).toHaveTextContent("Admin read the channel platform on Dec 9 at 2:02 PM.");
  });

  it("is an Info notice with an X once the read has ended, and the X tells the server and hides it in this browser", async () => {
    const a = api({ ended: [ended()] });
    await open(a);
    const n = list().getByTestId("group-read-ended");
    expect(n).toHaveAttribute("data-severity", "info");
    expect(within(n).getByRole("link", { name: "Open the channel" })).toBeInTheDocument();
    fireEvent.click(within(n).getByRole("button", { name: /Close notice: Dana \(an Admin\) read/ }));
    expect(a.seen).toHaveBeenCalledWith({ groupId: 4, admin: "Dana", startedAt: AT - 600_000 });
    expect(list().queryByTestId("group-read-ended")).toBeNull();
    await flush();
  });

  it("does not draw the ended notice while the same Admin reads again", async () => {
    await open(api({ live: [live()], ended: [ended()] }));
    expect(list().queryByTestId("group-read-ended")).toBeNull();
    expect(list().getByTestId("group-read-live")).toBeInTheDocument();
  });

  it("keeps a close that the server did not take: it is hidden here and the next read decides", async () => {
    const a = api({ ended: [ended()] });
    a.seen.mockRejectedValue(new Error("down"));
    await open(a);
    fireEvent.click(list().getByRole("button", { name: /Close notice/ }));
    await flush();
    expect(list().queryByTestId("group-read-ended")).toBeNull();
  });
});

describe("Admins who read one thing at once are one notice (#1433, mockup Lots)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("combines the words: two Admins are reading, the last stops, and it clears when the last read lapses", async () => {
    const a = api({ live: [live(), live({ admin: "Priya", text: "Priya (an Admin) is reading the channel platform.", since: AT - 90_000, until: AT + 120_000 }), live({ groupId: 9, group: "docs", admin: "Sam", text: "Sam (an Admin) is reading the channel docs." })] });
    await open(a);
    const all = list().getAllByTestId("group-read-live");
    expect(all).toHaveLength(2);
    const both = all.find((n) => /Priya/.test(n.textContent ?? ""))!;
    expect(within(both).getByText("Dana (an Admin) and Priya (an Admin) are reading the channel platform.").tagName).toBe("B");
    expect(both).toHaveTextContent("The notice clears about 30 seconds after the last stops.");
    expect(all.find((n) => /Sam/.test(n.textContent ?? ""))).toHaveTextContent("30 seconds after Sam stops.");
    // Dana's read lapses first: the notice stays for Priya, and names her alone.
    a.held.live = [live({ admin: "Priya", text: "Priya (an Admin) is reading the channel platform.", until: AT + 120_000 }), live({ groupId: 9, group: "docs", admin: "Sam", text: "Sam (an Admin) is reading the channel docs." })];
    await act(async () => {
      vi.setSystemTime(AT + 31_000);
      vi.advanceTimersByTime(31_000);
    });
    await flush();
    expect(list().getAllByTestId("group-read-live").find((n) => /Priya/.test(n.textContent ?? ""))).toHaveTextContent("Priya (an Admin) is reading the channel platform.");
  });

  it("combines the Admins who read one project, and leaves another project's own", async () => {
    await open(api({ plive: [pread(), pread({ admin: "Dana", text: "Dana (an Admin, not a member) is reading shop’s memory log." }), pread({ thread: "pmem:4:log", text: "Sam (an Admin, not a member) is reading garden’s memory log." })] }));
    const all = list().getAllByTestId("project-read-live");
    expect(all).toHaveLength(2);
    expect(all.find((n) => /Dana/.test(n.textContent ?? ""))).toHaveTextContent("Root (an Admin, not a member) and Dana (an Admin, not a member) are reading shop’s memory log. The notice clears about 30 seconds after the last stops.");
  });

  it("words one, two and three or more Admins, counts an Admin once, and leaves a sentence it cannot cut as the server said it", () => {
    const r = (admin: string, text = `${admin} (an Admin) is reading the channel platform.`) => ({ admin, text });
    expect(combineReads([r("Dana")])).toEqual({ text: "Dana (an Admin) is reading the channel platform.", stops: "Dana stops" });
    expect(combineReads([r("Admin", "Admin is reading the channel platform.")]).stops).toBe("the Admin stops");
    expect(combineReads([r("Dana"), r("Dana")]).stops).toBe("Dana stops");
    expect(combineReads([r("Dana"), r("Priya")])).toEqual({ text: "Dana (an Admin) and Priya (an Admin) are reading the channel platform.", stops: "the last stops" });
    expect(combineReads([r("Dana"), r("Priya"), r("Sam")]).text).toBe("Dana (an Admin), Priya (an Admin) and Sam (an Admin) are reading the channel platform.");
    expect(combineReads([r("Dana", "Reading."), r("Priya", "Also reading.")])).toEqual({ text: "Reading.", stops: "the last stops" });
    expect(combineReads([r("Dana"), r("Priya", "Priya reads")]).text).toBe("Dana (an Admin) and Priya are reading the channel platform.");
  });
});

describe("an Admin's read of a project's memory (#1433, view 6)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("is Critical while it is live, with the server's sentence in bold, the stays line and no X, and goes at its deadline", async () => {
    const a = api({ plive: [pread()] });
    await open(a);
    const n = list().getByTestId("project-read-live");
    expect(n).toHaveAttribute("data-severity", "crit");
    expect(within(n).getByText("Root (an Admin, not a member) is reading shop’s memory log.").tagName).toBe("B");
    expect(n).toHaveTextContent("The notice clears about 30 seconds after Root stops.");
    expect(within(n).getByText("It cannot be dismissed while the read is live.")).toBeInTheDocument();
    // Its X only puts the popup away: a live read stays listed and counted until it ends (#1657).
    expect(within(n).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([expect.stringMatching(/^Close notice: /)]);
    a.held.plive = [];
    a.held.pended = [pread({ severity: "info", text: "Root (an Admin, not a member) read shop’s memory log." })];
    await act(async () => {
      vi.setSystemTime(AT + 31_000);
      vi.advanceTimersByTime(31_000);
    });
    expect(screen.queryByTestId("project-read-live")).toBeNull();
    expect(screen.getByTestId("project-read-ended")).toHaveTextContent("Root (an Admin, not a member) read shop’s memory log.");
  });

  it("names the admin secret as the Admin", async () => {
    await open(api({ plive: [pread({ admin: "Admin" })] }));
    expect(screen.getByTestId("project-read-live")).toHaveTextContent("30 seconds after the Admin stops.");
  });

  it("is Info with an X once it ended: the X tells the server with the read's thread, Admin and start, and hides it here", async () => {
    const a = api({ pended: [pread({ severity: "info", text: "Root (an Admin, not a member) read shop’s memory log." })] });
    await open(a);
    const n = list().getByTestId("project-read-ended");
    expect(n).toHaveAttribute("data-severity", "info");
    fireEvent.click(within(n).getByRole("button", { name: /Close notice: Root/ }));
    expect(a.projectSeen).toHaveBeenCalledWith({ thread: "pmem:3:log", admin: "Root", startedAt: AT - 60_000 });
    expect(list().queryByTestId("project-read-ended")).toBeNull();
    await flush();
    expect(a.read).toHaveBeenCalledTimes(2);
  });

  it("keeps a close the server did not take hidden here, does not draw an ended read beside its live one, and copes with a feed that has no project reads", async () => {
    const a = api({ pended: [pread({ severity: "info" })] });
    a.projectSeen.mockRejectedValue(new Error("down"));
    await open(a);
    fireEvent.click(list().getByRole("button", { name: /Close notice/ }));
    await flush();
    expect(list().queryByTestId("project-read-ended")).toBeNull();
    cleanup();
    await open(api({ plive: [pread()], pended: [pread({ severity: "info" })] }));
    expect(list().queryByTestId("project-read-ended")).toBeNull();
    cleanup();
    await open(api({ noProjectReads: true, notices: [note(1)] }));
    expect(list().getAllByTestId("access-notice")).toHaveLength(1);
  });
});

describe("a read that is answered late", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("is dropped when a newer read began or the page went: only the latest answer is drawn", async () => {
    const a = api({ notices: [note(1, { text: "Old." })] });
    let release: () => void = () => undefined;
    const first = new Promise<void>((r) => (release = r));
    a.read.mockImplementationOnce(async () => {
      await first;
      return { ok: true as const, serverTime: Date.now(), notices: [note(1, { text: "Stale." })], alerts: [] };
    });
    vi.setSystemTime(AT);
    const r = render(<Page a={a} rev={0} />);
    r.rerender(<Page a={a} rev={1} />);
    await flush();
    release();
    await flush();
    expect(list().queryByText("Stale.")).toBeNull();
    expect(list().getByText("Old.")).toBeInTheDocument();
    r.unmount();
  });
});

describe("the live API", () => {
  it("asks the routes the server has, with the console's header", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await accessNoticesApi.read();
    await accessNoticesApi.channelReads();
    await accessNoticesApi.seen({ groupId: 4, admin: "Dana", startedAt: 9 });
    await accessNoticesApi.projectSeen({ thread: "pmem:3:log", admin: "Root", startedAt: 9 });
    await accessNoticesApi.acknowledge(12);
    await accessNoticesApi.record(3, 2, 25);
    expect(fetchMock.mock.calls.map((c) => [(c as unknown as [string, RequestInit])[1].method, (c as unknown as [string])[0]])).toEqual([
      ["GET", "/api/fleet/respond/access-notices"],
      ["GET", "/api/fleet/respond/group-channel-reads"],
      ["POST", "/api/fleet/respond/group-channel-reads/seen"],
      ["POST", "/api/fleet/respond/project-reads/seen"],
      ["POST", "/api/fleet/respond/group-notices/12/acknowledge"],
      ["GET", "/api/fleet/respond/brain/projects/3/record?page=2&pageSize=25&askPage=1&askPageSize=25"],
    ]);
  });
});

describe("the clock a notice leaves on (#1578)", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));

  it("still fires at the deadline when the page draws again after the deadline but before its timer ran, as on a busy machine", () => {
    vi.setSystemTime(AT);
    const onPass = vi.fn();
    const deadlines = [AT + 1000];
    const hook = renderHook(({ n }) => ({ n, now: useClockAt(deadlines, 0, onPass) }), { initialProps: { n: 0 } });
    // The deadline passes, and a draw (a fleet stream update) happens before the late timer callback has run.
    vi.setSystemTime(AT + 1500);
    hook.rerender({ n: 1 });
    act(() => void vi.advanceTimersByTime(2000));
    expect(onPass).toHaveBeenCalledTimes(1);
    expect(hook.result.current.now).toBeGreaterThanOrEqual(AT + 1000);
  });
});
