// The lower-right notice (#1506): severities with a shape, a word and a color, the order, the count behind three, the wait that pointer and focus hold, and the critical notice that stays.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoticeCorner, useCornerNotices, type CornerNotice } from "./NoticeCorner";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const note = (id: string, over: Partial<CornerNotice> = {}): CornerNotice => ({ id, severity: "info", name: `Note ${id}`, body: `Body ${id}`, ...over });

/** A place that raises notices, as the wall or a page does. */
function Place({ items }: { items: CornerNotice[] }) {
  useCornerNotices(items);
  return null;
}
const show = (items: CornerNotice[]) =>
  render(
    <>
      <Place items={items} />
      <NoticeCorner />
    </>,
  );

describe("the lower-right notice", () => {
  it("draws nothing while no place has a notice", () => {
    const { container } = show([]);
    expect(container.querySelector(".corner")).toBeNull();
  });

  it("gives each severity its own word and shape, and a critical notice is an alert", () => {
    show([note("a", { severity: "info" }), note("b", { severity: "warn" }), note("c", { severity: "crit" })]);
    const c = screen.getByRole("alert", { name: "Critical: Note c" });
    expect(c).toHaveClass("cnote", "crit");
    expect(c).toHaveTextContent("Critical");
    expect(c.querySelector("svg")).not.toBeNull();
    expect(screen.getByRole("status", { name: "Warning: Note b" })).toHaveTextContent("Warning");
    expect(screen.getByRole("status", { name: "Info: Note a" })).toHaveTextContent("Info");
    expect(screen.getByRole("region", { name: "Notices" })).toBeInTheDocument();
  });

  it("puts the most severe first, then the newest, and notices first seen together keep their place's order", () => {
    vi.useFakeTimers();
    const { rerender } = show([note("old")]);
    act(() => void vi.advanceTimersByTime(5000));
    rerender(
      <>
        <Place items={[note("old"), note("new1"), note("new2"), note("warn", { severity: "warn" })]} />
        <NoticeCorner />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show all 4" }));
    expect([...document.querySelectorAll(".cnote")].map((e) => e.getAttribute("aria-label"))).toEqual(["Warning: Note warn", "Info: Note new1", "Info: Note new2", "Info: Note old"]);
  });

  it("shows three and counts the rest, then shows all", () => {
    show([1, 2, 3, 4, 5].map((n) => note(String(n))));
    expect(document.querySelectorAll(".cnote")).toHaveLength(3);
    expect(screen.getByText("2 more notices, less severe or older")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(document.querySelectorAll(".cnote")).toHaveLength(5);
    expect(screen.queryByText(/more notices?, less severe/)).toBeNull();
  });

  it("goes back to three shown after Show all once the notices drop to three or fewer", () => {
    const five = [1, 2, 3, 4, 5].map((n) => note(String(n)));
    const { rerender } = show(five);
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    const draw = (items: CornerNotice[]) =>
      rerender(
        <>
          <Place items={items} />
          <NoticeCorner />
        </>,
      );
    draw(five.slice(0, 3));
    expect(document.querySelectorAll(".cnote")).toHaveLength(3);
    // New ones arriving later start from three again, not from "all".
    draw(five);
    expect(document.querySelectorAll(".cnote")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Show all 5" })).toBeInTheDocument();
  });

  it("says notice, not notices, for one more", () => {
    show([1, 2, 3, 4].map((n) => note(String(n))));
    expect(screen.getByText("1 more notice, less severe or older")).toBeInTheDocument();
  });

  it("has an X named for the notice, a button that records an acknowledgement, and actions of its own", () => {
    const close = vi.fn();
    const ack = vi.fn();
    show([note("a", { onClose: close, onAck: ack, actions: <a href="#/x">Open it</a>, testId: "mine" })]);
    const n = screen.getByTestId("mine");
    expect(within(n).getByRole("link", { name: "Open it" })).toBeInTheDocument();
    fireEvent.click(within(n).getByRole("button", { name: "Close notice: Note a" }));
    fireEvent.click(within(n).getByRole("button", { name: "Acknowledge" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(ack).toHaveBeenCalledTimes(1);
  });

  it("has no X or action row when it has neither, and a close label of its own when given one", () => {
    show([note("a"), note("b", { onClose: () => {}, closeLabel: "Close this message" })]);
    expect(screen.getAllByTestId("corner-notice")[1]!.querySelector(".acts")).toBeNull();
    expect(screen.getAllByRole("button", { name: /Close/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Close this message" })).toBeInTheDocument();
  });

  it("goes when its place stops raising it, and when the place unmounts", () => {
    const { rerender, unmount } = show([note("a")]);
    expect(screen.getByText("Body a")).toBeInTheDocument();
    rerender(
      <>
        <Place items={[]} />
        <NoticeCorner />
      </>,
    );
    expect(document.querySelector(".cnote")).toBeNull();
    rerender(
      <>
        <Place items={[note("b")]} />
        <NoticeCorner />
      </>,
    );
    expect(screen.getByText("Body b")).toBeInTheDocument();
    unmount();
    cleanup();
    show([]);
    expect(document.querySelector(".cnote")).toBeNull();
  });

  it("collects the notices of two places in one corner", () => {
    render(
      <>
        <Place items={[note("a")]} />
        <Place items={[note("a", { severity: "warn" })]} />
        <NoticeCorner />
      </>,
    );
    expect(document.querySelectorAll(".cnote")).toHaveLength(2);
  });

  describe("a notice that clears itself", () => {
    it("clears after its wait, and waits while the pointer or focus is on it, a full wait after both leave (WCAG 2.2.1)", () => {
      vi.useFakeTimers();
      const expire = vi.fn();
      show([note("a", { autoHideMs: 9000, onExpire: expire })]);
      const n = screen.getByTestId("corner-notice");
      fireEvent.mouseEnter(n);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(expire).not.toHaveBeenCalled();
      fireEvent.focus(n);
      fireEvent.mouseLeave(n);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(expire).not.toHaveBeenCalled();
      // Focus moving inside the notice keeps it held; leaving it releases it.
      const inside = document.createElement("button");
      n.appendChild(inside);
      fireEvent.blur(n, { relatedTarget: inside });
      act(() => void vi.advanceTimersByTime(30_000));
      expect(expire).not.toHaveBeenCalled();
      fireEvent.blur(n, { relatedTarget: null });
      act(() => void vi.advanceTimersByTime(8_999));
      expect(expire).not.toHaveBeenCalled();
      act(() => void vi.advanceTimersByTime(2));
      expect(expire).toHaveBeenCalledTimes(1);
    });

    it("never clears a critical notice, whatever it asks for", () => {
      vi.useFakeTimers();
      const expire = vi.fn();
      show([note("a", { severity: "crit", autoHideMs: 1000, onExpire: expire })]);
      act(() => void vi.advanceTimersByTime(60_000));
      expect(expire).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });

    it("clears without an expiry handler and keeps a notice with no wait", () => {
      vi.useFakeTimers();
      show([note("a", { autoHideMs: 1000 }), note("b")]);
      act(() => void vi.advanceTimersByTime(5000));
      expect(document.querySelectorAll(".cnote")).toHaveLength(2);
    });
  });
});
