// Confirmations, where the lower-right stack sits and when it yields (#1683, mockup/podium-align-notices.html sections 10 to 14). Folding itself is in components/NoticeCorner.test.tsx.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NoticeCorner } from "./components/NoticeCorner";
import { NoticeDock } from "./components/NoticeDock";
import { useCornerNotices, type CornerNotice } from "./components/noticeStore";
import { raiseSaid } from "./memoriesView";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
const note = (id: string, over: Partial<CornerNotice> = {}): CornerNotice => ({ id, severity: "info", name: `Note ${id}`, body: `Body ${id}`, ...over });
function Place({ items }: { items: CornerNotice[] }) {
  useCornerNotices(items);
  return null;
}
const tree = (items: CornerNotice[], page?: React.ReactNode) => (
  <>
    <Place items={items} />
    <div className="podium">
      {page}
      <NoticeDock />
    </div>
    <NoticeCorner />
  </>
);
const popup = () => document.querySelector<HTMLElement>(".corner");
const cards = () => [...(popup()?.querySelectorAll(".cnote") ?? [])].map((c) => c.getAttribute("aria-label"));
const bell = () => screen.getByTestId("notice-bell");
/** Lets the page's observer and the focus settle. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 5))));

describe("confirmations (#1683, G10)", () => {
  it("removes a confirmation with no action once its countdown ends", () => {
    vi.useFakeTimers();
    render(tree([]));
    act(() => raiseSaid({ id: "t-checked", title: "Marked as checked", text: "It is confirmed." }));
    expect(bell()).toHaveTextContent("1 notice");
    wait(10_100);
    expect(popup()).toBeNull();
    expect(bell()).toHaveTextContent("No notices");
  });
});

describe("where the stack sits (#1683)", () => {
  const css = readFileSync(resolve(__dirname, "fleet.css"), "utf8");
  it("is 14 px from the right and above the bottom of the window, at every width, over the notifications area", () => {
    expect(css).toMatch(/\.podium \.corner \{ position: fixed; right: 14px; bottom: 14px; z-index: 30;/);
    expect(css).not.toMatch(/\.podium \.corner \{ right: 8px/);
  });
  it("is drawn under an open menu when a Critical card is raised", () => {
    expect(css).toContain(".podium .corner.under { z-index: 19; }");
  });
  it("still covers the pinned notifications area when it is drawn under a menu", () => {
    const dock = Number(/\.podium \.cdock \{ position: fixed;[^}]*z-index: (\d+);/.exec(css)![1]);
    const under = Number(/\.podium \.corner\.under \{ z-index: (\d+); \}/.exec(css)![1]);
    expect(dock).toBeLessThan(under);
  });
});

const COMPOSER = (
  <div className="ch-composer">
    <textarea aria-label="Message General" />
    <button type="button">Send message</button>
  </div>
);
const items = [note("crit", { severity: "crit" }), note("warn", { severity: "warn" }), note("info")];

describe("the stack yields (#1683, Q24)", () => {
  const composerAt = (top: number) =>
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return { top: this.classList.contains("ch-composer") ? top : 0, height: this.classList.contains("ch-composer") ? 60 : 0 } as DOMRect;
    });

  it("hides Info, Warning and the pager while a message box has focus, keeps a Critical card above the box, and comes back", async () => {
    composerAt(600);
    render(tree(items, COMPOSER));
    expect(popup()!.querySelector(".cpager")).not.toBeNull();
    const box = screen.getByRole("textbox", { name: "Message General" });
    act(() => box.focus());
    expect(cards()).toEqual(["Critical: Note crit"]);
    expect(popup()!.querySelector(".cpager")).toBeNull();
    expect(popup()!.style.bottom).toBe(`${window.innerHeight - 600 + 8}px`);
    expect(bell()).toHaveTextContent("3 notices");
    // The focus is where the person put it, and moving within the box keeps the stack yielding.
    expect(document.activeElement).toBe(box);
    act(() => screen.getByRole("button", { name: "Send message" }).focus());
    await settle();
    expect(cards()).toEqual(["Critical: Note crit"]);
    act(() => (document.activeElement as HTMLElement).blur());
    await settle();
    expect(popup()!.querySelector(".cpager")).not.toBeNull();
    expect(popup()!.style.bottom).toBe("");
  });

  it("rests a Critical card in the corner when there is no room for it above the box", () => {
    composerAt(40);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    render(tree(items, COMPOSER));
    act(() => screen.getByRole("textbox").focus());
    expect(cards()).toEqual(["Critical: Note crit"]);
    expect(popup()!.style.bottom).toBe("");
  });

  it("does not return between a press and its release, so the card cannot take the click", async () => {
    render(tree([note("warn", { severity: "warn" })], COMPOSER));
    act(() => screen.getByRole("textbox").focus());
    expect(popup()).toBeNull();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Send message" }));
    act(() => screen.getByRole("textbox").blur());
    await settle();
    expect(popup()).toBeNull();
    fireEvent.pointerUp(screen.getByRole("button", { name: "Send message" }));
    await settle();
    expect(popup()).not.toBeNull();
  });

  it.each([
    ["a menu", <div key="m" role="menu" />, "corner under"],
    ["a list of suggestions", <ul key="l" role="listbox" />, "corner under"],
    ["a modal dialog", (
      <div key="d" className="scrim">
        <div role="alertdialog" />
      </div>
    ), "corner"],
    ["a confirmation in the page", <div key="c" role="alertdialog" />, "corner"],
  ])("yields while %s is open", async (_, popupNode, cls) => {
    composerAt(600);
    const r = render(tree(items, COMPOSER));
    r.rerender(
      tree(
        items,
        <>
          {COMPOSER}
          {popupNode}
        </>,
      ),
    );
    await settle();
    expect(cards()).toEqual(["Critical: Note crit"]);
    expect(popup()!.className).toBe(cls);
    // Above the message box, but behind a modal dialog the card stays where it rests.
    expect(popup()!.style.bottom).toBe(popupNode.props.className === "scrim" ? "" : `${window.innerHeight - 600 + 8}px`);
    r.rerender(tree(items, COMPOSER));
    await settle();
    expect(cards()).toHaveLength(1);
    expect(popup()!.querySelector(".cpager")).not.toBeNull();
  });

  it.each([
    ["a hidden list", <ul key="h" role="listbox" hidden />],
    ["a closed row menu", (
      <details key="d">
        <div role="menu" />
      </details>
    )],
  ])("does not yield to %s", async (_, node) => {
    render(tree(items, node));
    await settle();
    expect(popup()!.querySelector(".cpager")).not.toBeNull();
  });

  it("yields to the text field of an answer to a session, and to a message being edited", () => {
    render(
      tree(
        [note("warn", { severity: "warn" })],
        <>
          <section className="ask">
            <textarea aria-label="Why" />
          </section>
          <div className="ed-box">
            <textarea aria-label="Edit your message" />
          </div>
        </>,
      ),
    );
    for (const name of ["Why", "Edit your message"]) {
      act(() => screen.getByRole("textbox", { name }).focus());
      expect(popup()).toBeNull();
      act(() => screen.getByRole("textbox", { name }).blur());
    }
  });

  it("holds the countdown of a hidden card, keeps the room the card had, and announces what arrives meanwhile", async () => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    const r = render(tree([note("a")], COMPOSER));
    act(() => screen.getByRole("textbox").focus());
    expect(popup()).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--notice-pop-h")).toBe("120px");
    r.rerender(tree([note("a"), note("b", { severity: "warn" })], COMPOSER));
    expect(screen.getByTestId("notice-announce")).toHaveTextContent("New notice. Warning: Note b");
    wait(60_000);
    expect(bell()).toHaveTextContent("2 notices");
    act(() => screen.getByRole("textbox").blur());
    await act(async () => void (await vi.advanceTimersByTimeAsync(5)));
    // The one being read stays in place: a new warning does not take it.
    expect(cards()).toEqual(["Info: Note a"]);
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(cards()).toEqual(["Warning: Note b"]);
  });
});
