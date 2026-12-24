// The lower-right notices of a change to a group's channel (#1488, mockup/podium-group-channels.html "Lower-right notice"): shown on any page, staying until dismissed, the severity the server
// chose, an Acknowledge button for a member and only an X for the person removed. Names are drawn as text.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { GroupNotices, groupNoticeWords } from "./GroupNotices";
import { NoticeCorner } from "./components/NoticeCorner";
import { setListOpen } from "./components/noticeStore";
import { FleetView } from "./FleetApp";
import { stateFrom } from "./testState";
import { groupNoticesApi, type GroupNoticesApi, type RespondApi, type GroupNoticesRead, type GroupNoticeView } from "./respondApi";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const AT = new Date(2026, 11, 4, 8, 30).getTime();
const n = (id: number, over: Partial<GroupNoticeView> = {}): GroupNoticeView => ({ id, groupId: 7, group: "platform-team", action: "added", personName: "Ines Calloway", byName: "Dana Whitlock", byAdmin: true, at: AT, kind: "member", severity: "info", closeOnly: false, ...over });
const read = (notices: GroupNoticeView[]): GroupNoticesRead => ({ ok: true, serverTime: AT, total: notices.length, notices });
function api(notices: GroupNoticeView[] | (() => GroupNoticeView[]), ack: GroupNoticesApi["acknowledge"] = vi.fn(async () => ({ ok: true as const }))) {
  return { read: vi.fn(async () => read(typeof notices === "function" ? notices() : notices)), acknowledge: ack } satisfies GroupNoticesApi;
}
/** Any page: the notices and the corner that draws them. */
function Page({ a, on = true, rev = 0 }: { a: GroupNoticesApi; on?: boolean; rev?: number }) {
  return (
    <>
      <GroupNotices api={a} on={on} rev={rev} />
      <NoticeCorner />
    </>
  );
}

describe("the words of a notice", () => {
  const t = (v: GroupNoticeView) => {
    const { container } = render(<p>{groupNoticeWords(v)}</p>);
    return container.textContent;
  };
  it("says each action to a member, with who did it as an Admin", () => {
    expect(t(n(1))).toBe("Ines Calloway was added to platform-team by Dana Whitlock (an Admin). Ines Calloway can read everything in the channel.");
    expect(t(n(2, { action: "removed", personName: "Sam Reyes" }))).toBe("Sam Reyes was removed from platform-team by Dana Whitlock (an Admin). What Sam Reyes wrote stays.");
    expect(t(n(3, { action: "revoked", personName: "Boris" }))).toBe("Boris was revoked by Dana Whitlock (an Admin), so Boris is not a member of platform-team while it is revoked. What Boris wrote stays.");
    expect(t(n(4, { action: "restored", personName: "Boris" }))).toBe("Boris was restored by Dana Whitlock (an Admin), so Boris is a member of platform-team again and can read everything in it.");
    expect(t(n(5, { action: "archived", personName: null, kind: "admin" }))).toBe("The group platform-team was archived by Dana Whitlock (an Admin). Its channel is archived with it.");
    expect(t(n(6, { action: "unarchived", personName: null }))).toBe("The group platform-team was unarchived by Dana Whitlock (an Admin). Its channel is back, with its messages and membership lines.");
  });
  it("says each step of a permanent delete, with who did it, the counts and the lapse day (#1496)", () => {
    const g = { group: "design-1796385600000", personName: null, kind: "admin" as const };
    const d = (approved: number, of: number, admins = of) => ({ approved, of, admins, expiresAt: Date.UTC(2026, 11, 12, 12) });
    expect(t(n(1, { ...g, action: "delete_requested", severity: "warning", detail: d(1, 3), link: "Admin > Archived channels" }))).toBe(
      "Dana Whitlock (an Admin) asked to permanently delete design-1796385600000. Your answer is needed: 1 of 3 Admins has approved. The request lapses on Dec 12.",
    );
    expect(t(n(2, { ...g, action: "delete_approved", detail: d(2, 3) }))).toBe("Dana Whitlock (an Admin) approved deleting design-1796385600000. 2 of 3 Admins have approved.");
    expect(t(n(3, { ...g, action: "delete_refused", severity: "warning" }))).toBe("Dana Whitlock (an Admin) refused to delete design-1796385600000. The request ended and nothing was deleted.");
    expect(t(n(4, { ...g, action: "delete_expired", byName: "Podium", byAdmin: false }))).toBe("The request to delete design-1796385600000 lapsed after 7 days with no answer. Nothing was deleted. An Admin can ask again.");
    expect(t(n(5, { ...g, action: "deleted", severity: "critical", detail: d(3, 3) }))).toBe(
      "design-1796385600000 was permanently deleted. All 3 Admins approved. Its messages, membership lines, acknowledgements and memberships are gone. Its id and its spend history stay.",
    );
    expect(t(n(6, { ...g, action: "deleted", detail: d(1, 1) }))).toContain("The only Admin approved.");
    // The admin secret and a missing detail fall back to words that are still true.
    expect(t(n(7, { ...g, action: "delete_refused", byName: "Admin" }))).toBe("An Admin refused to delete design-1796385600000. The request ended and nothing was deleted.");
    expect(t(n(8, { ...g, action: "delete_requested", byName: "Podium", byAdmin: false }))).toContain("Podium asked to permanently delete design-1796385600000. Your answer is needed: 1 of 1 Admins has approved. The request lapses on ");
    expect(t(n(9, { ...g, action: "delete_approved" }))).toContain("0 of 0 Admins have approved.");
    expect(t(n(10, { ...g, action: "deleted" }))).toContain("The only Admin approved.");
  });
  it("says it to the person removed, in the second person", () => {
    expect(t(n(1, { action: "removed", kind: "removed", closeOnly: true, severity: "critical" }))).toBe("You were removed from platform-team by Dana Whitlock (an Admin). You can no longer read its channel. What you wrote stays in it.");
    expect(t(n(3, { action: "removed", kind: "removed", closeOnly: true, severity: "critical", hasChannel: false }))).toBe("You were removed from platform-team by Dana Whitlock (an Admin).");
    expect(t(n(4, { action: "revoked", kind: "removed", closeOnly: true, severity: "critical", hasChannel: false }))).toBe("Dana Whitlock (an Admin) revoked your token, which removed you from platform-team.");
    expect(t(n(5, { action: "archived", kind: "admin", severity: "warning", hasChannel: false }))).toBe("The group platform-team was archived by Dana Whitlock (an Admin).");
    expect(t(n(6, { action: "unarchived", kind: "admin", severity: "warning", hasChannel: false }))).toBe("The group platform-team was unarchived by Dana Whitlock (an Admin).");
    expect(t(n(2, { action: "revoked", kind: "removed", closeOnly: true, severity: "critical" }))).toBe("Dana Whitlock (an Admin) revoked your token, which removed you from platform-team. You can no longer read its channel. What you wrote stays in it.");
  });
  it("names the admin secret and a change the server made without calling either an Admin by name", () => {
    expect(t(n(1, { byName: "Admin" }))).toContain("by an Admin.");
    expect(t(n(2, { byName: "Podium", byAdmin: false }))).toContain("by Podium.");
    expect(t(n(3, { action: "removed", personName: null }))).toContain("A person since deleted was removed");
  });
});

describe("the notices on any page", () => {
  it("are a notice in the corner each, with the severity the server chose and a shape, a word and a color", async () => {
    render(<Page a={api([n(1), n(2, { action: "removed", severity: "warning" }), n(3, { action: "removed", kind: "removed", closeOnly: true, severity: "critical" })])} />);
    // The popup shows one; the list shows all three.
    await screen.findByTestId("group-notice");
    act(() => setListOpen(true));
    const all = within(screen.getByRole("dialog", { name: "Notifications" })).getAllByTestId("group-notice");
    // The server's time, not the time the console first saw it.
    expect(all[0]!.querySelector("time")).toHaveAttribute("datetime", new Date(n(3).at).toISOString());
    expect(all.map((x) => x.getAttribute("data-severity"))).toEqual(["crit", "warn", "info"]);
    expect(all[0]).toHaveAccessibleName(/^Critical: You were removed from platform-team/);
  });

  it("give a request to delete a Review the request link to Admin > Archived channels, a name in bold, and Acknowledge (#1496)", async () => {
    const req = n(1, { group: "design-1796385600000", action: "delete_requested", personName: null, kind: "admin", severity: "warning", detail: { approved: 1, of: 3, admins: 3, expiresAt: Date.UTC(2026, 11, 12) }, link: "Admin > Archived channels" });
    render(<Page a={api([req, n(2, { action: "delete_refused", personName: null, kind: "admin", severity: "warning", detail: { approved: 1, of: 3, admins: 3, expiresAt: 0 } })])} />);
    // The popup shows one; the list shows both.
    await screen.findByTestId("group-notice");
    act(() => setListOpen(true));
    const [first, second] = within(screen.getByRole("dialog", { name: "Notifications" })).getAllByTestId("group-notice");
    expect(within(first!).getByRole("link", { name: "Review the request" })).toHaveAttribute("href", "#/admin/archived-channels");
    expect(within(first!).getByRole("button", { name: "Acknowledge" })).toBeInTheDocument();
    expect(first!.querySelector("b")).toHaveTextContent("Dana Whitlock");
    expect(within(second!).queryByRole("link")).toBeNull();
  });

  it("stay until dismissed: no timer clears one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Page a={api([n(1)])} />);
    await screen.findByTestId("group-notice");
    act(() => void vi.advanceTimersByTime(10 * 60_000));
    expect(screen.getByTestId("group-notice")).toBeInTheDocument();
  });

  it("give a member an Acknowledge button and an X that only puts it away, and Acknowledge stores it and clears the notice", async () => {
    let owed = [n(1), n(2, { id: 2, personName: "Sam Reyes" })];
    const ack = vi.fn(async (id: number) => {
      owed = owed.filter((x) => x.id !== id);
      return { ok: true as const };
    });
    const a = api(() => owed, ack);
    render(<Page a={a} />);
    const first = (await screen.findAllByTestId("group-notice"))[0]!;
    fireEvent.click(within(first).getByRole("button", { name: /^Close notice/ }));
    expect(ack).not.toHaveBeenCalled();
    // The X put the first away from the popup only, so the other one shows.
    const second = screen.getByTestId("group-notice");
    expect(second).not.toBe(first);
    fireEvent.click(within(second).getByRole("button", { name: "Acknowledge" }));
    expect(ack).toHaveBeenCalledWith(expect.any(Number));
    // The one put away is still owed: it is out of the popup and in the list.
    await waitFor(() => expect(screen.queryByTestId("group-notice")).toBeNull());
    act(() => setListOpen(true));
    expect(within(screen.getByRole("dialog", { name: "Notifications" })).getAllByTestId("group-notice")).toHaveLength(1);
    act(() => setListOpen(false));
  });

  it("give the person removed an X and no Acknowledge, and the X closes it by the same call", async () => {
    const ack = vi.fn(async () => ({ ok: true as const }));
    render(<Page a={api([n(9, { action: "removed", kind: "removed", closeOnly: true, severity: "critical" })], ack)} />);
    const note = await screen.findByTestId("group-notice");
    expect(within(note).queryByRole("button", { name: "Acknowledge" })).toBeNull();
    fireEvent.click(within(note).getByRole("button", { name: /^Close notice: .*removed from platform-team/ }));
    expect(ack).toHaveBeenCalledWith(9);
    await waitFor(() => expect(screen.queryByTestId("group-notice")).toBeNull());
  });

  it("come back when an acknowledgement is refused, so a notice is never lost without being recorded", async () => {
    const ack = vi.fn(async () => {
      throw new Error("down");
    });
    render(<Page a={api([n(1)], ack)} />);
    fireEvent.click(await screen.findByRole("button", { name: "Acknowledge" }));
    await waitFor(() => expect(ack).toHaveBeenCalled());
    expect(await screen.findByTestId("group-notice")).toBeInTheDocument();
  });

  it("read again when the stream's counter moves, and not on a timer", async () => {
    const a = api([n(1)]);
    const { rerender } = render(<Page a={a} rev={0} />);
    await screen.findByTestId("group-notice");
    expect(a.read).toHaveBeenCalledTimes(1);
    rerender(<Page a={a} rev={1} />);
    await waitFor(() => expect(a.read).toHaveBeenCalledTimes(2));
  });

  it("read nothing for someone who is not signed in as a person, and draw nothing", async () => {
    const a = api([n(1)]);
    render(<Page a={a} on={false} />);
    await act(async () => {});
    expect(a.read).not.toHaveBeenCalled();
    expect(screen.queryByTestId("group-notice")).toBeNull();
  });

  it("draw nothing when the read fails, and never a notice about the failure", async () => {
    const a = { read: vi.fn(async () => Promise.reject(new Error("no"))), acknowledge: vi.fn() } as unknown as GroupNoticesApi;
    render(<Page a={a} />);
    await act(async () => {});
    expect(screen.queryByTestId("group-notice")).toBeNull();
  });

  it("draw a name as text, never as markup", async () => {
    render(<Page a={api([n(1, { personName: "<img src=x onerror=alert(1)>" })])} />);
    const note = await screen.findByTestId("group-notice");
    expect(note.querySelector("img")).toBeNull();
    expect(note).toHaveTextContent("<img src=x onerror=alert(1)> was added");
  });
});

describe("the real api", () => {
  it("reads and acknowledges through the respond routes, with the respond header", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true, notices: [] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await groupNoticesApi.read();
    await groupNoticesApi.acknowledge(12);
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/fleet/respond/group-notices", expect.objectContaining({ method: "GET" }));
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/api/fleet/respond/group-notices/12/acknowledge", expect.objectContaining({ method: "POST", headers: expect.objectContaining({ "X-Podium-Respond": "1" }) }));
  });
});

describe("on the console's pages (#1488)", () => {
  const respond = (me: unknown) => ({ me: vi.fn(async () => me), signIn: vi.fn(), signOut: vi.fn(), ask: vi.fn(), answer: vi.fn(), message: vi.fn(), discard: vi.fn() }) as unknown as RespondApi;
  const ED = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
  const noFetch = () => vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}), text: async () => "{}" })));

  it("show on the wall and on Traffic for a signed-in person", async () => {
    noFetch();
    const a = api([n(1)]);
    const { unmount } = render(<FleetView state={stateFrom()} respondApi={respond(ED)} groupNoticesApi={a} />);
    expect(await screen.findByTestId("group-notice")).toBeInTheDocument();
    unmount();
    render(<FleetView traffic state={stateFrom()} respondApi={respond(ED)} groupNoticesApi={a} />);
    expect(await screen.findByTestId("group-notice")).toBeInTheDocument();
    expect(a.read).toHaveBeenCalledTimes(2);
  });

  it("read nothing for a visitor who is not signed in, or for the admin secret, which has no person", async () => {
    noFetch();
    const a = api([n(1)]);
    render(<FleetView state={stateFrom()} respondApi={respond({ enabled: true, signedIn: false })} groupNoticesApi={a} />);
    await act(async () => {});
    cleanup();
    render(<FleetView state={stateFrom()} respondApi={respond({ enabled: true, signedIn: true, name: "Admin", id: null, admin: true })} groupNoticesApi={a} />);
    await act(async () => {});
    expect(a.read).not.toHaveBeenCalled();
  });
});
