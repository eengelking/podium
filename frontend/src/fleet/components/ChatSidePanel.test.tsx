// Chat's right panel (#1036): fixed tabs Members and Pinned, arrows only when the tabs do not fit, the X and Escape, and a divider that resizes it by keyboard.
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { ChatSidePanel, type SideTab } from "./ChatSidePanel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
beforeEach(() => localStorage.clear());

function Harness(p: { members?: boolean; onClose?: () => void; start?: SideTab }) {
  const [tab, setTab] = useState<SideTab>(p.start ?? "members");
  return (
    <div className="ch-split">
      <button type="button" aria-controls="ch-members">
        Members
      </button>
      <ChatSidePanel
        id="ch-members"
        label="My group"
        tab={tab}
        onTab={setTab}
        onClose={p.onClose ?? (() => {})}
        members={p.members === false ? null : { count: 4, view: <p>the members</p> }}
        pinned={{ count: 27, view: <p>the pins</p> }}
      />
    </div>
  );
}

describe("ChatSidePanel", () => {
  it("is one named panel with Members chosen first, and Pinned beside it with its count", () => {
    render(<Harness />);
    expect(screen.getByRole("complementary", { name: "Right panel of My group" })).toHaveAttribute("id", "ch-members");
    const tabs = screen.getByRole("tablist", { name: "Right panel" });
    expect(tabs).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Members 4" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Pinned 27" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tabpanel", { name: "Members 4" })).toHaveTextContent("the members");
    expect(screen.queryByRole("tab", { name: /Thread/ })).toBeNull();
  });

  it("switches tabs by click and by the arrow keys, Home and End", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("tab", { name: "Pinned 27" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("the pins");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Pinned 27" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Members 4" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Members 4" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Members 4" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Pinned 27" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Pinned 27" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "Members 4" })).toHaveAttribute("aria-selected", "true");
  });

  it("has only the Pinned tab where there is no member list (a Direct Message)", () => {
    render(<Harness members={false} />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Pinned 27"]);
    expect(screen.getByRole("tabpanel")).toHaveTextContent("the pins");
  });

  it("shows the tab arrows only when the tabs do not fit", () => {
    render(<Harness />);
    expect(screen.queryByRole("button", { name: "Earlier tabs" })).toBeNull();
    cleanup();
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Earlier tabs" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Later tabs" }));
    expect(screen.getByRole("tab", { name: "Pinned 27" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "Later tabs" })).toBeDisabled();
  });

  it("closes from its X and on Escape, and puts the focus back on what opened it", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close panel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Members" })).toHaveFocus();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("leaves an Escape something else already used", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const used = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    used.preventDefault();
    document.body.dispatchEvent(used);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("has a divider that the arrow keys widen and narrow, between 260 and 700 px, remembered, and Home resets", () => {
    render(<Harness />);
    const rz = screen.getByRole("separator", { name: "Resize the right panel" });
    const panel = screen.getByRole("complementary");
    expect(rz).toHaveAttribute("aria-valuemin", "260");
    expect(rz).toHaveAttribute("aria-valuemax", "700");
    expect(rz).toHaveAttribute("aria-valuenow", "300");
    expect(rz.querySelector(".pn-grip")).not.toBeNull();
    // The panel is on the right, so Left widens it.
    fireEvent.keyDown(rz, { key: "ArrowLeft" });
    expect(rz).toHaveAttribute("aria-valuenow", "316");
    expect(panel.style.getPropertyValue("--pn-w")).toBe("316px");
    fireEvent.keyDown(rz, { key: "ArrowRight", shiftKey: true });
    expect(rz).toHaveAttribute("aria-valuenow", "268");
    fireEvent.keyDown(rz, { key: "ArrowRight", shiftKey: true });
    expect(rz).toHaveAttribute("aria-valuenow", "260");
    expect(JSON.parse(localStorage.getItem("podium.panels") ?? "{}")).toMatchObject({ chat: 260 });
    fireEvent.keyDown(rz, { key: "Home" });
    expect(rz).toHaveAttribute("aria-valuenow", "300");
  });
});
