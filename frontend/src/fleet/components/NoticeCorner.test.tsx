// The notifications (#1506, #1547): severities with a shape, a word and a color, the order, the one popup notice with its X and its bar of Back, a position and Next, what is announced, the wait that
// pointer and focus hold, the area that counts them, and the list over the page, with its focus and its place above any dialog.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { NoticeCorner } from "./NoticeCorner";
import { NoticeDock, StatusLine } from "./NoticeDock";
import { dropNotice, raiseNotice, sayStatus, useCornerNotices, type CornerNotice } from "./noticeStore";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.location.hash = "";
});

const note = (id: string, over: Partial<CornerNotice> = {}): CornerNotice => ({ id, severity: "info", name: `Note ${id}`, body: `Body ${id}`, ...over });

/** A place that raises notices, as the wall or a page does. */
function Place({ items }: { items: CornerNotice[] }) {
  useCornerNotices(items);
  return null;
}
const tree = (items: CornerNotice[], more?: React.ReactNode) => (
  <>
    <Place items={items} />
    <div className="podium">
      <NoticeDock />
    </div>
    <NoticeCorner />
    {more}
  </>
);
const show = (items: CornerNotice[], more?: React.ReactNode) => {
  const r = render(tree(items, more));
  return { ...r, draw: (next: CornerNotice[], also: React.ReactNode = more) => r.rerender(tree(next, also)) };
};

const popup = () => document.querySelector<HTMLElement>(".corner");
const shown = () => popup()?.querySelector(".cnote")?.getAttribute("aria-label") ?? null;
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const position = () => popup()?.querySelector(".cpos")?.textContent ?? null;
const bell = () => screen.getByTestId("notice-bell");
const list = () => screen.queryByRole("dialog", { name: "Notifications" });
const listed = () => [...(list()?.querySelectorAll(".cnote") ?? [])].map((e) => e.getAttribute("aria-label"));
const openList = () => fireEvent.click(bell());
const polite = () => screen.getByTestId("notice-announce").textContent;
const assertive = () => screen.getByTestId("notice-announce-critical").textContent;
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("the popup notice", () => {
  it("draws nothing while no place has a notice", () => {
    show([]);
    expect(popup()).toBeNull();
  });

  it("shows one notice, the most severe first, with its word and shape, and announces a critical one as an alert", () => {
    show([note("a"), note("b", { severity: "warn" }), note("c", { severity: "crit" })]);
    expect(document.querySelectorAll(".cnote")).toHaveLength(1);
    const c = screen.getByRole("alert", { name: "Critical: Note c" });
    expect(c).toHaveClass("cnote", "crit");
    expect(c).toHaveTextContent("Critical");
    expect(c.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Notices" })).toBeInTheDocument();
  });

  it("pages through them with Back and Next, saying where it is, and dismisses nothing", () => {
    const close = vi.fn();
    show([note("a", { onClose: close }), note("b", { severity: "warn", onClose: close }), note("c", { severity: "crit", onClose: close })]);
    expect(position()).toBe("1 of 3");
    expect(button("Back")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Back"));
    expect(position()).toBe("1 of 3");
    fireEvent.click(button("Next"));
    expect(shown()).toBe("Warning: Note b");
    // A notice paged to is not announced again.
    expect(popup()!.querySelector(".cnote")).toHaveAttribute("role", "group");
    fireEvent.click(button("Next"));
    expect(shown()).toBe("Info: Note a");
    expect(button("Next")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button("Next"));
    expect(position()).toBe("3 of 3");
    fireEvent.click(button("Back"));
    expect(position()).toBe("2 of 3");
    expect(close).not.toHaveBeenCalled();
  });

  it("draws no bar for a single notice, and no Hide button anywhere", () => {
    show([note("a")]);
    expect(screen.queryByTestId("notice-pager")).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
    expect(document.querySelector(".chide")).toBeNull();
  });

  it("draws a bar of only Back, the position and Next from two notices on", () => {
    show([note("a"), note("b")]);
    const bar = screen.getByTestId("notice-pager");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Back", "Next"]);
    expect(bar).toHaveTextContent("1 of 2");
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
  });

  it("puts the most severe first, then the newest, and notices first seen together keep their place's order", () => {
    vi.useFakeTimers();
    const { draw } = show([note("old")]);
    wait(5000);
    draw([note("old"), note("new1"), note("new2"), note("warn", { severity: "warn" })]);
    openList();
    expect(listed()).toEqual(["Warning: Note warn", "Info: Note new1", "Info: Note new2", "Info: Note old"]);
  });

  it("leaves the shown notice in place when another arrives, raising the count, and announces the new one by name", () => {
    vi.useFakeTimers();
    const { draw } = show([note("a")]);
    wait(1000);
    draw([note("a"), note("b", { severity: "warn" })]);
    expect(shown()).toBe("Info: Note a");
    expect(position()).toBe("2 of 2");
    expect(polite()).toBe("New notice. Warning: Note b");
    expect(assertive()).toBe("");
    fireEvent.click(button("Back"));
    expect(polite()).toBe("");
  });

  it("shows a new critical notice at once, and the answer to what the person did", () => {
    const { draw } = show([note("a")]);
    draw([note("a"), note("c", { severity: "crit" })]);
    expect(shown()).toBe("Critical: Note c");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    draw([note("a"), note("c", { severity: "crit" }), note("r", { reply: true })]);
    expect(shown()).toBe("Info: Note r");
    expect(screen.getByRole("status", { name: "Info: Note r" })).toBeInTheDocument();
  });

  it("announces a second critical notice that is not the one shown as an alert too", () => {
    const { draw } = show([note("a")]);
    draw([note("a"), note("c", { severity: "crit" }), note("d", { severity: "crit" })]);
    expect(assertive()).toBe("New notice. Critical: Note d");
  });

  it("takes the next notice into the place of one that goes", () => {
    const { draw } = show([note("a"), note("b"), note("c")]);
    fireEvent.click(button("Next"));
    expect(shown()).toBe("Info: Note b");
    draw([note("a"), note("c")]);
    expect(shown()).toBe("Info: Note c");
    draw([note("a")]);
    expect(shown()).toBe("Info: Note a");
    draw([]);
    expect(popup()).toBeNull();
  });

  it("closes the popup with the X of a notice that needs an action, keeps it in the list and the area, and brings it back for a new notice", () => {
    const ack = vi.fn();
    const { draw } = show([note("a", { onAck: ack })]);
    fireEvent.click(button("Close notice: Note a (stays in the list)"));
    expect(popup()).toBeNull();
    expect(ack).not.toHaveBeenCalled();
    expect(bell()).toHaveFocus();
    expect(bell()).toHaveTextContent("1 notice");
    draw([note("a", { onAck: ack })]);
    expect(popup()).toBeNull();
    draw([note("a", { onAck: ack }), note("b")]);
    expect(popup()).not.toBeNull();
    expect(position()).toBe("1 of 2");
    openList();
    expect(listed()).toEqual(expect.arrayContaining(["Info: Note a", "Info: Note b"]));
  });

  it("moves on to the next notice when the X puts one away, and focuses that card's X", () => {
    show([note("a", { onAck: () => {} }), note("b", { onAck: () => {} })]);
    fireEvent.click(button("Close notice: Note a (stays in the list)"));
    expect(shown()).toBe("Info: Note b");
    expect(screen.queryByTestId("notice-pager")).toBeNull();
    expect(button("Close notice: Note b (stays in the list)")).toHaveFocus();
  });

  it("dismisses a notice that needs no action with its X", () => {
    const close = vi.fn();
    show([note("a", { onClose: close })]);
    fireEvent.click(button("Close notice: Note a"));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("keeps a live read in the list and counted, and puts it away only from the popup", () => {
    const close = vi.fn();
    const { draw } = show([note("r", { severity: "crit", stays: "Stays while the read is live.", onClose: close }), note("b")]);
    expect(within(screen.getByTestId("corner-notice")).queryByRole("button", { name: "Acknowledge" })).toBeNull();
    fireEvent.click(button("Close notice: Note r (stays in the list)"));
    expect(close).not.toHaveBeenCalled();
    expect(shown()).toBe("Info: Note b");
    expect(bell()).toHaveTextContent("2 notices");
    draw([note("r", { severity: "crit", stays: "Stays while the read is live.", onClose: close }), note("b")]);
    openList();
    expect(listed()).toEqual(["Critical: Note r", "Info: Note b"]);
  });

  it("in the list, the X of a notice that needs an action closes it for that opening only, and a list of closed ones is not called empty", () => {
    show([note("a", { onAck: () => {} }), note("b", { onAck: () => {} })]);
    openList();
    const dialog = list()!;
    fireEvent.click(within(dialog).getByRole("button", { name: "Close notice: Note a (stays in the list)" }));
    expect(listed()).toEqual(["Info: Note b"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close notice: Note b (stays in the list)" }));
    expect(listed()).toEqual([]);
    expect(within(dialog).queryByText(/No notices/)).toBeNull();
    expect(within(dialog).getByText(/Every notice is closed for now/)).toBeInTheDocument();
    fireEvent.click(button("Close notifications"));
    openList();
    expect(listed()).toEqual(expect.arrayContaining(["Info: Note a", "Info: Note b"]));
  });

  it("in the list, the X of a notice that needs no action dismisses it", () => {
    const close = vi.fn();
    show([note("b", { onClose: close })]);
    openList();
    fireEvent.click(within(list()!).getByRole("button", { name: "Close notice: Note b" }));
    expect(close).toHaveBeenCalledTimes(1);
  });

it("keeps the focus in the popup after an X that dismisses a notice, as Hide kept it on the area (#1657)", () => {
    function Closing() {
      const [ids, setIds] = useState(["a", "b"]);
      useCornerNotices(ids.map((id) => note(id, { onClose: () => setIds((cur) => cur.filter((x) => x !== id)) })));
      return null;
    }
    render(
      <>
        <Closing />
        <NoticeCorner />
      </>,
    );
    fireEvent.click(button("Close notice: Note a"));
    expect(shown()).toBe("Info: Note b");
    expect(button("Close notice: Note b")).toHaveFocus();
  });

  it("names the X of a notice that stays in the list for that, and any other X as it was (#1657)", () => {
    show([note("a", { onAck: () => {} }), note("r", { severity: "crit", stays: "Stays." }), note("c", { onClose: () => {} }), note("d", { onClose: () => {}, closeLabel: "Turn off Note d" })]);
    expect(button("Close notice: Note r (stays in the list)")).toBeInTheDocument();
    fireEvent.click(button("Next"));
    expect(button("Close notice: Note a (stays in the list)")).toBeInTheDocument();
    fireEvent.click(button("Next"));
    expect(button("Close notice: Note c")).toBeInTheDocument();
    fireEvent.click(button("Next"));
    expect(button("Turn off Note d")).toBeInTheDocument();
  });

  it("names the bar for what it does, not as a second region of notices (#1657)", () => {
    show([note("a"), note("b")]);
    expect(within(popup()!).getByRole("group", { name: "Page through notices" })).toHaveAttribute("data-testid", "notice-pager");
  });

  it("stops the countdown line when the person asks for less motion (#1657)", () => {
    const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8");
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*\.ncd i\s*\{[^}]*animation:\s*none/);
  });

  it("has an X on every card and puts it first, then the link, then the buttons", () => {
    show([note("a", { onAck: () => {}, actions: <a href="#/x">Open it</a> })]);
    const n = screen.getByTestId("corner-notice");
    const order = [...n.querySelectorAll("button, a")].map((e) => e.getAttribute("aria-label") ?? e.textContent);
    expect(order).toEqual(["Close notice: Note a (stays in the list)", "Open it", "Acknowledge"]);
  });

  it("has an X named for the notice, a button that records an acknowledgement, and actions of its own", () => {
    const close = vi.fn();
    const ack = vi.fn();
    show([note("a", { onClose: close, onAck: ack, actions: <a href="#/x">Open it</a>, testId: "mine" })]);
    const n = screen.getByTestId("mine");
    expect(within(n).getByRole("link", { name: "Open it" })).toBeInTheDocument();
    fireEvent.click(within(n).getByRole("button", { name: "Acknowledge" }));
    expect(ack).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("has no action row when it has none, an X all the same, and a close label of its own when given one", () => {
    show([note("a"), note("b", { onClose: () => {}, closeLabel: "Close this message" })]);
    expect(screen.getByTestId("corner-notice").querySelector(".acts")).toBeNull();
    expect(button("Close notice: Note a")).toBeInTheDocument();
    fireEvent.click(button("Next"));
    expect(button("Close this message")).toBeInTheDocument();
  });

  it("has an X but no Acknowledge on a notice that stays, and says how long it does", () => {
    show([note("a", { stays: "Stays until the certificate is replaced.", onClose: () => {}, onAck: () => {} })]);
    const n = screen.getByTestId("corner-notice");
    expect(n).toHaveTextContent("Stays until the certificate is replaced.");
    expect(within(n).queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(within(n).getByRole("button", { name: "Close notice: Note a (stays in the list)" })).toBeInTheDocument();
  });

  it("says the day with the time for a notice of another day, using the time the server gave", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 7, 15, 0) });
    const at = new Date(2026, 10, 26, 14, 2).getTime();
    show([note("a", { at })]);
    const time = popup()!.querySelector("time")!;
    expect(time).toHaveAttribute("datetime", new Date(at).toISOString());
    expect(time.textContent).toContain(new Date(at).toLocaleDateString([], { month: "short", day: "numeric" }));
  });

  it("goes when its place stops raising it, and when the place unmounts", () => {
    const { draw, unmount } = show([note("a")]);
    expect(screen.getByText("Body a")).toBeInTheDocument();
    draw([]);
    expect(document.querySelector(".cnote")).toBeNull();
    draw([note("b")]);
    expect(screen.getByText("Body b")).toBeInTheDocument();
    unmount();
    show([]);
    expect(document.querySelector(".cnote")).toBeNull();
  });

  it("collects the notices of two places", () => {
    render(
      <>
        <Place items={[note("a")]} />
        <Place items={[note("a", { severity: "warn" })]} />
        <NoticeCorner />
      </>,
    );
    expect(position()).toBe("1 of 2");
  });

  it("keeps a raised notice until it is dropped, and forgets it when the console goes", () => {
    const { unmount } = show([]);
    act(() => raiseNotice(note("r"), 60_000));
    expect(shown()).toBe("Info: Note r");
    act(() => dropNotice("r"));
    act(() => dropNotice("r"));
    expect(popup()).toBeNull();
    act(() => raiseNotice(note("r"), 60_000));
    unmount();
    show([]);
    expect(popup()).toBeNull();
  });

  it("leaves room under the page for the popup while it shows", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(123);
    const seen: ResizeObserverCallback[] = [];
    const gone = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          seen.push(cb);
        }
        observe() {}
        disconnect = gone;
      },
    );
    show([note("a")]);
    const height = () => document.documentElement.style.getPropertyValue("--notice-pop-h");
    expect(height()).toBe("123px");
    act(() => seen[0]!([], {} as ResizeObserver));
    fireEvent.click(button("Close notice: Note a"));
    expect(height()).toBe("");
    expect(gone).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("a notice that folds into the list (#1683)", () => {
  const listedCount = () => bell().textContent;

  it("leaves the corner after its wait and stays listed and counted, not dismissed", () => {
    vi.useFakeTimers();
    const close = vi.fn();
    show([note("a", { onClose: close })]);
    wait(9_999);
    expect(popup()).not.toBeNull();
    wait(2);
    expect(popup()).toBeNull();
    expect(listedCount()).toContain("1 notice");
    expect(close).not.toHaveBeenCalled();
    openList();
    expect(listed()).toEqual(["Info: Note a"]);
    expect(document.querySelector(".ncd")).toBeNull();
    fireEvent.click(button("Close notice: Note a"));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not come back to the corner when a new notice arrives, and the pager does not count it", () => {
    vi.useFakeTimers();
    const { draw } = show([note("a")]);
    wait(10_001);
    draw([note("a"), note("b", { severity: "warn" })]);
    expect(shown()).toBe("Warning: Note b");
    expect(position()).toBeNull();
  });

  it("waits while the pointer or focus is on it, a full wait after both leave (WCAG 2.2.1)", () => {
    vi.useFakeTimers();
    show([note("a")]);
    const n = screen.getByTestId("corner-notice");
    fireEvent.mouseEnter(n);
    wait(30_000);
    fireEvent.focus(n);
    fireEvent.mouseLeave(n);
    wait(30_000);
    // Focus moving inside the notice keeps it held; leaving it releases it.
    const inside = document.createElement("button");
    n.appendChild(inside);
    fireEvent.blur(n, { relatedTarget: inside });
    wait(30_000);
    expect(popup()).not.toBeNull();
    fireEvent.blur(n, { relatedTarget: null });
    wait(9_999);
    expect(popup()).not.toBeNull();
    wait(2);
    expect(popup()).toBeNull();
  });

  it("draws a line along the card's bottom edge that runs for the wait and turns dashed while held", () => {
    show([note("a")]);
    const n = screen.getByTestId("corner-notice");
    const line = n.querySelector(".ncd")!;
    expect(line).toHaveAttribute("aria-hidden", "true");
    expect(line).not.toHaveClass("held");
    expect((line.querySelector("i") as HTMLElement).style.animationDuration).toBe("10000ms");
    fireEvent.mouseEnter(n);
    expect(line).toHaveClass("held");
    fireEvent.mouseLeave(n);
    expect(line).not.toHaveClass("held");
  });

  it.each([
    ["a warning", { severity: "warn" as const }],
    ["a critical notice", { severity: "crit" as const }],
    ["an Acknowledge card", { onAck: () => {} }],
    ["a live read", { stays: "It stays in the list while the read is live." }],
    ["one whose link leads to something to decide", { decide: true }],
  ])("never folds %s, and draws no line", (_, over) => {
    vi.useFakeTimers();
    show([note("a", over)]);
    wait(60_000);
    expect(popup()).not.toBeNull();
    expect(document.querySelector(".ncd")).toBeNull();
  });

  it("puts a card that asks for a decision only away with its X, and dismisses nothing", () => {
    const close = vi.fn();
    show([note("a", { decide: true, onClose: close })]);
    fireEvent.click(button("Close notice: Note a (stays in the list)"));
    expect(popup()).toBeNull();
    openList();
    expect(listed()).toEqual(["Info: Note a"]);
    expect(close).not.toHaveBeenCalled();
  });

  it("counts only while it can be seen: paged away it waits, and the open list counts it", () => {
    vi.useFakeTimers();
    show([note("a", { severity: "warn" }), note("b")]);
    wait(30_000);
    fireEvent.click(button("Next"));
    wait(9_000);
    fireEvent.click(button("Back"));
    wait(30_000);
    fireEvent.click(button("Next"));
    expect(shown()).toBe("Info: Note b");
    fireEvent.click(button("Back"));
    openList();
    wait(10_001);
    fireEvent.click(button("Close notifications"));
    expect(position()).toBeNull();
  });

  it("waits while the tab is hidden", () => {
    vi.useFakeTimers();
    const state = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    show([note("a")]);
    wait(30_000);
    expect(popup()).not.toBeNull();
    state.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    wait(10_001);
    expect(popup()).toBeNull();
  });
});

describe("confirmations (#1683, Q22)", () => {
  const confirm = (over: Partial<CornerNotice> = {}) => act(() => raiseNotice(note("c", { onClose: () => dropNotice("c"), ...over })));

  it("goes entirely when it has no action", () => {
    vi.useFakeTimers();
    show([]);
    confirm();
    wait(10_001);
    expect(popup()).toBeNull();
    expect(bell()).toHaveTextContent("No notices");
  });

  it("folds when it has an action, which stays reachable in the list, and a second press shows a new card", () => {
    vi.useFakeTimers();
    show([]);
    confirm({ actions: <button type="button">Undo: restore it</button> });
    wait(60_000);
    expect(popup()).toBeNull();
    expect(bell()).toHaveTextContent("1 notice");
    openList();
    expect(within(list()!).getByRole("button", { name: "Undo: restore it" })).toBeInTheDocument();
    fireEvent.click(button("Close notifications"));
    confirm({ actions: <button type="button">Undo: restore it</button> });
    expect(shown()).toBe("Info: Note c");
    expect(bell()).toHaveTextContent("1 notice");
    act(() => dropNotice("c"));
  });

  it("never folds or goes when it keeps something still to do, and its X ends it", () => {
    vi.useFakeTimers();
    show([]);
    confirm({ keeps: true });
    wait(60_000);
    expect(popup()).not.toBeNull();
    expect(document.querySelector(".ncd")).toBeNull();
    fireEvent.click(button("Close notice: Note c"));
    expect(bell()).toHaveTextContent("No notices");
  });

  it("goes at the end of its life when it is given one, seen or not", () => {
    vi.useFakeTimers();
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    show([]);
    act(() => raiseNotice(note("c"), 60_000));
    wait(59_999);
    expect(popup()).not.toBeNull();
    wait(2);
    expect(popup()).toBeNull();
  });
});

describe("the notifications area", () => {
  it("says there are none, then counts them by severity", () => {
    const { draw } = show([]);
    expect(bell()).toHaveTextContent("No notices");
    draw([note("a", { severity: "crit" }), note("b", { severity: "warn" }), note("c"), note("d"), note("e")]);
    expect(bell()).toHaveTextContent("5 notices");
    expect([...bell().querySelectorAll("[data-severity]")].map((e) => e.textContent!.trim())).toEqual(["1 critical", "1 warning", "3 info"]);
    draw([note("b", { severity: "warn" }), note("f", { severity: "warn" })]);
    expect(bell()).toHaveTextContent("2 warnings");
  });

  it("opens and closes the list from its line and its edge tab", () => {
    show([note("a")]);
    expect(bell()).toHaveAttribute("aria-expanded", "false");
    expect(bell()).toHaveAttribute("aria-controls", "podium-notice-list");
    openList();
    expect(bell()).toHaveAttribute("aria-expanded", "true");
    expect(list()).toHaveAttribute("id", "podium-notice-list");
    expect(button("Hide notifications")).toHaveAttribute("aria-expanded", "true");
    openList();
    expect(list()).toBeNull();
    fireEvent.click(button("Show notifications"));
    expect(list()).not.toBeNull();
    fireEvent.click(button("Hide notifications"));
    expect(list()).toBeNull();
  });
});

describe("the list", () => {
  it("holds every notice with its count, in place of the popup, and closing it dismisses nothing", () => {
    const close = vi.fn();
    show([note("a", { onClose: close }), note("b", { severity: "warn" })]);
    openList();
    expect(listed()).toEqual(["Warning: Note b", "Info: Note a"]);
    expect(list()).toHaveTextContent("2, most severe first");
    expect(popup()).toBeNull();
    expect(document.body).toHaveClass("notices-open");
    expect(button("Close notifications")).toHaveFocus();
    fireEvent.click(button("Close notifications"));
    expect(list()).toBeNull();
    expect(document.body).not.toHaveClass("notices-open");
    expect(close).not.toHaveBeenCalled();
    expect(position()).toBe("1 of 2");
  });

  it("says so when there is nothing in it", () => {
    show([]);
    openList();
    expect(list()).toHaveTextContent("No notices. New ones appear here and in the lower-right corner.");
  });

  it("returns the focus to what opened it, and closes on Esc and a press outside, not inside", () => {
    show([note("a")]);
    bell().focus();
    openList();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(list()).toBeNull();
    expect(bell()).toHaveFocus();
    openList();
    fireEvent.mouseDown(list()!);
    expect(list()).not.toBeNull();
    fireEvent.mouseDown(screen.getByTestId("notice-scrim"));
    expect(list()).toBeNull();
    expect(bell()).toHaveFocus();
  });

  it("gives the focus to the area when what opened it is gone", () => {
    show([note("a")]);
    openList();
    fireEvent.click(button("Close notifications"));
    expect(bell()).toHaveFocus();
  });

  it("holds the focus: Tab goes round, and focus put outside comes back", () => {
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    show([note("a", { onClose: () => {} })]);
    openList();
    const first = button("Close notifications");
    const last = button("Close notice: Note a");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    // A press on the list's own words leaves nothing focused.
    last.blur();
    fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: "x" });
    expect(last).toHaveFocus();
    outside.focus();
    expect(first).toHaveFocus();
    outside.remove();
  });

  it("keeps the focus in the list when a dismissed notice takes its button with it", () => {
    const { draw } = show([note("a", { onClose: () => {} }), note("b")]);
    openList();
    button("Close notice: Note a").focus();
    draw([note("b")]);
    expect(button("Close notifications")).toHaveFocus();
  });

  it("closes when a link in it is followed or the page changes, and stays for a link that opens a new tab", () => {
    show([note("a", { actions: <a href="#/admin">Admin</a> }), note("b", { actions: <a href="https://example.com" target="_blank" rel="noreferrer">Notes</a> })]);
    openList();
    fireEvent.click(screen.getByRole("link", { name: "Notes" }));
    expect(list()).not.toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "Admin" }));
    expect(list()).toBeNull();
    expect(bell()).not.toHaveFocus();
    openList();
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    expect(list()).toBeNull();
  });

  it("shows what a notice's control could not do, for 6 seconds, in the list too", () => {
    vi.useFakeTimers();
    show([], <StatusLine />);
    openList();
    act(() => sayStatus("Could not close the notice: no. Try again."));
    expect(within(list()!).getByRole("status")).toHaveTextContent("Could not close the notice: no. Try again.");
    wait(6001);
    expect(screen.queryByText(/Could not close/)).toBeNull();
  });

  it("lies over a dialog: it takes the keys, Esc closes only the list, and the dialog stays blurred until it closes itself", () => {
    const closeModal = vi.fn();
    const page = vi.fn();
    document.addEventListener("keydown", page);
    const modal = (
      <Modal titleId="t" title="A dialog" onClose={closeModal}>
        <p>Words</p>
      </Modal>
    );
    const { draw } = show([note("a")], modal);
    openList();
    expect(document.body).toHaveClass("modal-open", "notices-open");
    // A dialog that opens while the list is up does not take the keys from it.
    draw(
      [note("a")],
      <>
        {modal}
        <Modal titleId="u" title="A second dialog" onClose={closeModal}>
          <p>More</p>
        </Modal>
      </>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(list()).toBeNull();
    expect(closeModal).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(document.body).toHaveClass("modal-open");
    draw([note("a")], null);
    expect(document.body).not.toHaveClass("modal-open");
    document.removeEventListener("keydown", page);
  });
});
