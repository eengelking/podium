import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, renderHook } from "@testing-library/react";
import { FleetView } from "./FleetApp";
import { CopyCell } from "./components/FactsBar";
import { clampWidth, keyWidth } from "./useResizable";
import { CHAT_FRAME_MS, useFleet, type FleetSource } from "./useFleet";
import { useTheme } from "./useTheme";
import { makeSession, makeState } from "./fixtures";
import { stateFrom } from "./testState";
import { openWallOptions } from "./wallOptionsTesting";

beforeEach(() => {
  localStorage.clear();
  for (const k of ["theme", "themeName", "mode"]) delete document.documentElement.dataset[k];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function cols(container: HTMLElement, width = 1440) {
  const el = container.querySelector(".cols") as HTMLElement;
  Object.defineProperty(el, "clientWidth", { configurable: true, value: width });
  el.getBoundingClientRect = () => ({ left: 0, right: width, width, top: 0, bottom: 800, height: 800, x: 0, y: 0, toJSON: () => ({}) });
  return el;
}

describe("resize handles", () => {
  it("are separators with orientation, value and labels", () => {
    render(<FleetView state={stateFrom()} />);
    const rail = screen.getByRole("separator", { name: "Resize orchestrator list" });
    const side = screen.getByRole("separator", { name: "Resize activity panel" });
    for (const h of [rail, side]) {
      expect(h).toHaveAttribute("aria-orientation", "vertical");
      expect(h).toHaveAttribute("tabindex", "0");
    }
    expect(rail).toHaveAttribute("aria-valuenow", "252");
    expect(side).toHaveAttribute("aria-valuenow", "340");
  });

  it("arrow keys move 16 px, Shift 48 px, Home resets, and widths persist", () => {
    const { container } = render(<FleetView state={stateFrom()} />);
    const el = cols(container);
    const rail = screen.getByRole("separator", { name: "Resize orchestrator list" });
    fireEvent.keyDown(rail, { key: "ArrowRight" });
    expect(rail).toHaveAttribute("aria-valuenow", "268");
    fireEvent.keyDown(rail, { key: "ArrowRight", shiftKey: true });
    expect(rail).toHaveAttribute("aria-valuenow", "316");
    expect(el.style.getPropertyValue("--rail-w")).toBe("316px");
    expect(JSON.parse(localStorage.getItem("podium.panels")!)).toEqual({ rail: 316 });
    const side = screen.getByRole("separator", { name: "Resize activity panel" });
    fireEvent.keyDown(side, { key: "ArrowLeft" });
    expect(side).toHaveAttribute("aria-valuenow", "356");
    fireEvent.keyDown(rail, { key: "Home" });
    expect(rail).toHaveAttribute("aria-valuenow", "252");
    expect(JSON.parse(localStorage.getItem("podium.panels")!)).toEqual({ side: 356 });
  });

  it("drag sets the width within limits; double-click resets", () => {
    // jsdom has no PointerEvent; a MouseEvent subclass carries clientX like the real one.
    class FakePointerEvent extends MouseEvent {
      pointerId: number;
      constructor(type: string, init: MouseEventInit & { pointerId?: number } = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    }
    vi.stubGlobal("PointerEvent", FakePointerEvent);
    const { container } = render(<FleetView state={stateFrom()} />);
    cols(container);
    const rail = screen.getByRole("separator", { name: "Resize orchestrator list" });
    fireEvent.pointerDown(rail, { button: 0, pointerId: 1, clientX: 252 });
    fireEvent.pointerMove(rail, { clientX: 300, pointerId: 1 });
    expect(rail).toHaveAttribute("aria-valuenow", "300");
    expect(localStorage.getItem("podium.panels")).toBeNull();
    fireEvent.pointerMove(rail, { clientX: 20, pointerId: 1 });
    expect(rail).toHaveAttribute("aria-valuenow", "180");
    fireEvent.pointerUp(rail, { clientX: 1000, pointerId: 1 });
    expect(rail).toHaveAttribute("aria-valuenow", "440");
    expect(JSON.parse(localStorage.getItem("podium.panels")!)).toEqual({ rail: 440 });
    fireEvent.doubleClick(rail);
    expect(rail).toHaveAttribute("aria-valuenow", "252");
  });

  it("clamps to the panel limits and keeps the main column at least 420 px", () => {
    expect(clampWidth("rail", 100, 1440, 340)).toBe(180);
    expect(clampWidth("rail", 900, 1440, 340)).toBe(440);
    expect(clampWidth("side", 100, 1440, 252)).toBe(260);
    expect(clampWidth("side", 800, 1440, 252)).toBe(700);
    expect(clampWidth("side", 700, 1200, 252)).toBe(528);
    expect(keyWidth("rail", "ArrowLeft", false, 252)).toBe(236);
    expect(keyWidth("side", "ArrowLeft", true, 340)).toBe(388);
    expect(keyWidth("rail", "Home", false, 300)).toBeUndefined();
    expect(keyWidth("rail", "a", false, 300)).toBeNull();
    // a position the browser could not give (NaN) never becomes a width
    expect(clampWidth("rail", Number.NaN, 1440, 340)).toBe(252);
  });

  it("survives storage that throws", () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    render(<FleetView state={stateFrom()} />);
    const rail = screen.getByRole("separator", { name: "Resize orchestrator list" });
    expect(() => fireEvent.keyDown(rail, { key: "ArrowRight" })).not.toThrow();
    get.mockRestore();
    set.mockRestore();
  });
});

describe("copy resume and fork commands (#352)", () => {
  const cell = (label: string, name: string, text: string) => render(<CopyCell label={label} name={name} text={text} tip="What it does" />);

  it("writes the command and shows Copied with a check, then reverts", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    cell("Resume", "Copy resume command", "cd /x && claude --resume s1");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy resume command" }));
    });
    expect(writeText).toHaveBeenCalledWith("cd /x && claude --resume s1");
    expect(screen.getByRole("button")).toHaveTextContent("Copied");
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.getByRole("button")).toHaveTextContent("Command");
  });

  it("copies the fork command the same way", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    cell("Fork", "Copy fork command", "cd /x && claude --resume s1 --fork-session");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy fork command" }));
    });
    expect(writeText).toHaveBeenCalledWith("cd /x && claude --resume s1 --fork-session");
    expect(screen.getByRole("button")).toHaveTextContent("Copied");
  });

  it("leaves the cell as it was when the clipboard refuses, with no fallback field", async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    cell("Fork", "Copy fork command", "cd /x && claude --resume s1 --fork-session");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy fork command" }));
    });
    expect(screen.getByRole("button")).toHaveTextContent("Command");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("opens the popup below the cell when the scrolling page has no room above it, so the top is never clipped", () => {
    const { container } = cell("Fork", "Copy fork command", "x");
    const wrap = container.querySelector(".fact.copy") as HTMLElement;
    const tip = wrap.querySelector(".tip") as HTMLElement;
    Object.defineProperty(tip, "offsetHeight", { value: 190 });
    const top = (n: number) => ({ top: n, bottom: n + 40, left: 0, right: 0, width: 0, height: 40, x: 0, y: n, toJSON: () => ({}) }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this === wrap ? top(120) : top(60);
    });
    fireEvent.mouseEnter(wrap);
    expect(wrap).toHaveClass("below");
    spy.mockImplementation(function (this: Element) {
      return this === wrap ? top(400) : top(60);
    });
    fireEvent.mouseEnter(wrap);
    expect(wrap).not.toHaveClass("below");
    spy.mockRestore();
  });

  it("points the button at a tooltip popup, and Escape closes it until the pointer leaves", () => {
    const { container } = cell("Fork", "Copy fork command", "x");
    const tip = screen.getByRole("tooltip", { hidden: true });
    expect(tip).toHaveTextContent("What it does");
    expect(screen.getByRole("button")).toHaveAttribute("aria-describedby", tip.id);
    const wrap = container.querySelector(".fact.copy")!;
    fireEvent.keyDown(screen.getByRole("button"), { key: "Escape" });
    expect(wrap).toHaveClass("dismissed");
    fireEvent.mouseLeave(wrap);
    expect(wrap).not.toHaveClass("dismissed");
  });

  it("keeps Escape's dismissal while keyboard focus is still in the cell, even after the pointer leaves", () => {
    const { container } = cell("Fork", "Copy fork command", "x");
    const wrap = container.querySelector(".fact.copy")!;
    const btn = screen.getByRole("button");
    btn.focus();
    fireEvent.keyDown(btn, { key: "Escape" });
    fireEvent.mouseLeave(wrap);
    expect(wrap).toHaveClass("dismissed");
    fireEvent.blur(btn);
    expect(wrap).not.toHaveClass("dismissed");
  });
});

describe("accessibility", () => {
  it("charts are images with labels; every control is a button, link, input or select", () => {
    const { container } = render(<FleetView state={stateFrom()} />);
    fireEvent.click(container.querySelector(".wall .card")!);
    const imgs = screen.getAllByRole("img").filter((e) => e.tagName.toLowerCase() === "svg");
    expect(imgs).toHaveLength(3);
    for (const i of imgs) expect(i).toHaveAccessibleName(/last 60 seconds/);
    const clickables = [...container.querySelectorAll("[onclick], [role=button]")];
    expect(clickables).toHaveLength(0);
    openWallOptions();
    expect(screen.getByRole("combobox", { name: "Theme" })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Mode" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "History" })).toHaveAttribute("href", "#/history");
    expect(screen.queryByRole("link", { name: "Usage dashboard" })).not.toBeInTheDocument();
  });
});

function osPrefers(dark: boolean) {
  const listeners: Array<() => void> = [];
  const mql = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_: string, f: () => void) => listeners.push(f),
    removeEventListener: (_: string, f: () => void) => listeners.splice(listeners.indexOf(f), 1),
  };
  vi.stubGlobal("matchMedia", () => mql);
  return {
    flip(next: boolean) {
      mql.matches = next;
      listeners.slice().forEach((f) => f());
    },
  };
}

describe("theme", () => {
  const root = () => document.documentElement.dataset;

  it("defaults to Podium in system mode and follows the OS", () => {
    const os = osPrefers(true);
    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("podium");
    expect(result.current.mode).toBe("system");
    expect(result.current.resolved).toBe("dark");
    expect(root()).toMatchObject({ themeName: "podium", theme: "dark", mode: "system" });
    act(() => os.flip(false));
    expect(result.current.resolved).toBe("light");
    expect(root().theme).toBe("light");
  });

  it("picks a theme and a mode, applies them to <html> and remembers them across a remount", () => {
    osPrefers(false);
    const first = renderHook(() => useTheme());
    act(() => first.result.current.setTheme("nord"));
    act(() => first.result.current.setMode("dark"));
    expect(root()).toMatchObject({ themeName: "nord", theme: "dark", mode: "dark" });
    expect(JSON.parse(localStorage.getItem("podium.theme")!)).toEqual({ theme: "nord", mode: "dark" });
    first.unmount();
    const again = renderHook(() => useTheme());
    expect(again.result.current.theme).toBe("nord");
    expect(again.result.current.mode).toBe("dark");
  });

  it("keeps an old light or dark choice as Podium in that mode", () => {
    osPrefers(true);
    localStorage.setItem("podium.theme", JSON.stringify("light"));
    const { result } = renderHook(() => useTheme());
    expect(result.current).toMatchObject({ theme: "podium", mode: "light", resolved: "light" });
    expect(root()).toMatchObject({ themeName: "podium", theme: "light" });
  });

  it("survives blocked storage", () => {
    osPrefers(true);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useTheme());
    act(() => result.current.setTheme("gruvbox"));
    expect(result.current.theme).toBe("gruvbox");
    vi.restoreAllMocks();
  });
});

describe("theme picker", () => {
  it("lists every theme, shows the current one, and changes theme and mode from the top bar", () => {
    osPrefers(true);
    render(<FleetView state={stateFrom()} />);
    openWallOptions();
    const select = screen.getByRole("combobox", { name: "Theme" }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["podium", "solarized", "nord", "gruvbox", "catppuccin", "github"]);
    expect(select.value).toBe("podium");
    expect(screen.getByRole("radio", { name: "System" })).toBeChecked();
    fireEvent.change(select, { target: { value: "gruvbox" } });
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(select.value).toBe("gruvbox");
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    expect(document.documentElement.dataset).toMatchObject({ themeName: "gruvbox", theme: "light" });
    fireEvent.keyDown(screen.getByRole("radio", { name: "Light" }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("tabindex", "-1");
  });

  it("sits in the info row under the top bar, not in the top bar", () => {
    osPrefers(true);
    const { container } = render(<FleetView state={stateFrom()} />);
    openWallOptions();
    const select = screen.getByRole("combobox", { name: "Theme" });
    expect(select.closest(".banner")).not.toBeNull();
    expect(container.querySelector(".top")!.contains(select)).toBe(false);
  });

  it("goes away with the top bar", () => {
    osPrefers(true);
    render(<FleetView state={stateFrom()} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide top bar" }));
    expect(screen.queryByRole("combobox", { name: "Theme" })).not.toBeInTheDocument();
  });
});

describe("rail footer", () => {
  it("links the theme credits and the license and carries the copyright", () => {
    const { container } = render(<FleetView state={stateFrom()} />);
    const foot = container.querySelector(".rail .rail-foot") as HTMLElement;
    expect(foot).not.toBeNull();
    expect(screen.getByRole("link", { name: "Theme credits" })).toHaveAttribute("href", expect.stringContaining("docs/THIRD_PARTY_NOTICES.md"));
    expect(screen.getByRole("link", { name: "License" })).toHaveAttribute("href", expect.stringMatching(/\/LICENSE$/));
    expect(foot).toHaveTextContent("© 2026 Ed Engelking");
  });

  it("shows the server's version label: the number alone for a release, then the kind of build and its commit (#400, #1394)", () => {
    const { container, rerender } = render(<FleetView state={stateFrom({ server: { version: "1.1.0", build: null, reporterSupport: { min: "0.2.0", max: "1.1.0" } } })} />);
    expect(container.querySelector(".rail .rail-foot")).toHaveTextContent("Podium v1.1.0");
    expect(container.querySelector(".rail .rail-foot")).not.toHaveTextContent("Dev:");
    rerender(<FleetView state={stateFrom({ server: { version: "1.1.0", build: "a1b2c3d4", reporterSupport: { min: "0.2.0", max: "1.1.0" } } })} />);
    expect(container.querySelector(".rail .rail-foot")).toHaveTextContent("Podium v1.1.0-dev+a1b2c3d4");
    expect(container.querySelector(".rail .rail-foot")).not.toHaveTextContent("Dev:");
    rerender(<FleetView state={stateFrom({ server: { version: "1.1.0", build: "a1b2c3d4", nightly: "20261201", reporterSupport: { min: "0.2.0", max: "1.1.0" } } })} />);
    expect(container.querySelector(".rail .rail-foot")).toHaveTextContent("Podium v1.1.0-nightly.20261201+a1b2c3d4");
  });
});

class FakeSource implements FleetSource {
  static last: FakeSource | null = null;
  static opened = 0;
  readyState = 1;
  onerror: ((ev: Event) => void) | null = null;
  closed = false;
  private listeners = new Map<string, ((ev: MessageEvent) => void)[]>();
  constructor() {
    FakeSource.last = this;
    FakeSource.opened++;
  }
  addEventListener(type: string, fn: (ev: MessageEvent) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(new MessageEvent(type, { data: JSON.stringify(data) }));
  }
}

describe("useFleet", () => {
  it("loads state, applies stream messages, flags 6 s of silence and reconnects with a fresh snapshot", async () => {
    vi.useFakeTimers();
    FakeSource.opened = 0;
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe("live");
    expect(Object.keys(result.current.sessions)).toEqual(["s1"]);
    act(() => FakeSource.last!.emit("session", makeSession({ id: "s2", name: "two" })));
    expect(Object.keys(result.current.sessions).sort()).toEqual(["s1", "s2"]);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current.phase).toBe("live");
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.phase).toBe("disconnected");
    const before = FakeSource.opened;
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(FakeSource.opened).toBe(before + 1);
    act(() => FakeSource.last!.emit("snapshot", makeState({ sessions: [makeSession({ id: "s3", name: "three" })] })));
    expect(result.current.phase).toBe("live");
    expect(Object.keys(result.current.sessions)).toEqual(["s3"]);
    expect(result.current.gone.s1).toBe("done");
  });

  it("counts the stream's content-free chat event, for Chat to read again (#1034)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.chatRev;
    act(() => FakeSource.last!.emit("chat", { scope: "dm", owner: null, rev: 1 }));
    act(() => void vi.advanceTimersByTime(CHAT_FRAME_MS));
    expect(result.current.chatRev).toBe(before + 1);
  });

  // #1296: the server sends one chat event for each scope an action changed (a message across owners: a dm and a public one), and the page reads
  // once for them, not once for each.
  describe("chat events that arrive in one frame", () => {
    async function live() {
      vi.useFakeTimers();
      const fetchState = vi.fn().mockResolvedValue(makeState());
      const hook = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
      await act(async () => {
        await Promise.resolve();
      });
      return { ...hook, emit: (type: string, data: unknown) => act(() => FakeSource.last!.emit(type, data)), wait: (ms: number) => act(() => void vi.advanceTimersByTime(ms)) };
    }

    it("count once, however many there are, and none is held longer than a frame", async () => {
      const { result, wait } = await live();
      const before = result.current.chatRev;
      act(() => {
        for (const scope of ["dm", "public", "group"]) FakeSource.last!.emit("chat", { scope, owner: null, rev: 1 });
      });
      wait(CHAT_FRAME_MS - 1);
      expect(result.current.chatRev).toBe(before);
      wait(1);
      expect(result.current.chatRev).toBe(before + 1);
      // Nothing is left over for a later frame.
      wait(1000);
      expect(result.current.chatRev).toBe(before + 1);
    });

    it("are counted a frame after the first one, which later ones in the frame do not move", async () => {
      const { result, emit, wait } = await live();
      const before = result.current.chatRev;
      emit("chat", { scope: "dm", owner: null, rev: 1 });
      wait(10);
      emit("chat", { scope: "public", owner: null, rev: 2 });
      wait(CHAT_FRAME_MS - 10);
      expect(result.current.chatRev).toBe(before + 1);
    });

    it("count once for each frame they come in", async () => {
      const { result, emit, wait } = await live();
      const before = result.current.chatRev;
      emit("chat", { scope: "dm", owner: null, rev: 1 });
      wait(CHAT_FRAME_MS);
      emit("chat", { scope: "public", owner: null, rev: 2 });
      wait(CHAT_FRAME_MS);
      expect(result.current.chatRev).toBe(before + 2);
    });

    it("leave a snapshot alone: it counts at once, and the chat event before it is not counted a second time", async () => {
      const { result, emit, wait } = await live();
      const before = result.current.chatRev;
      emit("chat", { scope: "dm", owner: null, rev: 1 });
      emit("snapshot", makeState());
      expect(result.current.chatRev).toBe(before + 1);
      wait(1000);
      expect(result.current.chatRev).toBe(before + 1);
      // A chat event after it counts as before.
      emit("chat", { scope: "dm", owner: null, rev: 2 });
      wait(CHAT_FRAME_MS);
      expect(result.current.chatRev).toBe(before + 2);
    });

    it("are counted at once when the page is hidden, where a timer would be held back, and the other signals do not wait for the frame", async () => {
      const { result, emit, wait } = await live();
      const before = { chat: result.current.chatRev, reads: result.current.readsRev };
      const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      try {
        emit("chat", { scope: "dm", owner: null, rev: 1 });
        emit("reads", { rev: 1 });
        expect(result.current.chatRev).toBe(before.chat + 1);
        expect(result.current.readsRev).toBe(before.reads + 1);
        // One that was held while the page was still shown is not counted a second time when the page hides before its frame ends.
        hidden.mockReturnValue("visible");
        emit("chat", { scope: "dm", owner: null, rev: 2 });
        hidden.mockReturnValue("hidden");
        emit("chat", { scope: "public", owner: null, rev: 3 });
        expect(result.current.chatRev).toBe(before.chat + 2);
        wait(1000);
        expect(result.current.chatRev).toBe(before.chat + 2);
      } finally {
        hidden.mockRestore();
      }
    });

    it("leave no timer behind when the page goes away in the middle of them", async () => {
      const { unmount, emit } = await live();
      emit("chat", { scope: "dm", owner: null, rev: 1 });
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("counts the stream's content-free reads event, for the owner's notice of an Admin's read to be read again (#1073, #1074)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.readsRev;
    act(() => FakeSource.last!.emit("reads", { rev: 1 }));
    expect(result.current.readsRev).toBe(before + 1);
  });

  it("counts the stream's content-free replay event, for the owner to read who is replaying again (#1075)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.replayRev;
    act(() => FakeSource.last!.emit("replay", { rev: 1 }));
    expect(result.current.replayRev).toBe(before + 1);
    expect(result.current.chatRev).toBe(before);
  });

  it("counts the stream's content-free credentials event, for My reporters to read its notices and history again (#1434)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.credentialsRev;
    act(() => FakeSource.last!.emit("credentials", { rev: 1 }));
    expect(result.current.credentialsRev).toBe(before + 1);
    expect(result.current.brainAccessRev).toBe(before);
  });

  it("counts the stream's content-free group-notices event, for the corner to read what a person is owed again (#1488)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.groupNoticesRev;
    act(() => FakeSource.last!.emit("group-notices", { rev: 1 }));
    expect(result.current.groupNoticesRev).toBe(before + 1);
    expect(result.current.credentialsRev).toBe(before);
  });

  it("counts the stream's access-notices event, and a chat event of a group channel only, for the corner to read an Admin's reads again (#1433)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.accessNoticesRev;
    act(() => FakeSource.last!.emit("access-notices", { rev: 1 }));
    expect(result.current.accessNoticesRev).toBe(before + 1);
    act(() => FakeSource.last!.emit("chat", { rev: 1, scope: "public" }));
    expect(result.current.accessNoticesRev).toBe(before + 1);
    act(() => FakeSource.last!.emit("chat", { rev: 2, scope: "group" }));
    expect(result.current.accessNoticesRev).toBe(before + 2);
    act(() => FakeSource.last!.emit("group-notices", { rev: 1 }));
    expect(result.current.accessNoticesRev).toBe(before + 3);
  });

  it("counts the stream's content-free brain-access event, for My reporters to read the brain's switches again (#1395)", async () => {
    vi.useFakeTimers();
    const fetchState = vi.fn().mockResolvedValue(makeState());
    const { result } = renderHook(() => useFleet({ open: () => new FakeSource(), fetchState }));
    await act(async () => {
      await Promise.resolve();
    });
    const before = result.current.brainAccessRev;
    act(() => FakeSource.last!.emit("brain-access", { rev: 1 }));
    expect(result.current.brainAccessRev).toBe(before + 1);
    expect(result.current.readsRev).toBe(before);
  });

  it("reopens a stream the browser closed on error", () => {
    vi.useFakeTimers();
    FakeSource.opened = 0;
    renderHook(() => useFleet({ open: () => new FakeSource(), fetchState: () => new Promise(() => {}) }));
    const s = FakeSource.last!;
    s.readyState = 2;
    act(() => s.onerror?.(new Event("error")));
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(FakeSource.opened).toBe(2);
  });
});
