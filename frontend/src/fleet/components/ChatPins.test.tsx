// Pins in Chat (#1036): who may unpin, how a pinned row reads whatever its audience, the strip, the Pinned view and its pager, and the menu items.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within, act } from "@testing-library/react";
import type { ChatApi, PinItem } from "../chatData";
import { ChatPinStrip, ChatPinnedView, PIN_SIZE_DEFAULT, mayUnpin, pinnedOf } from "./ChatPins";
import { NOT_YOUR_PIN, PINNED_WORDS, messageMenu, othersMenu, pinItem } from "./ChatMenu";

afterEach(cleanup);

const T = new Date(2026, 11, 11, 9, 30).getTime();
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

const item = (i: number, byId: number | null = 2, message: unknown = { id: `m${i}`, authorName: "Maya", mine: false, text: `Text ${i}\nsecond line` }): PinItem<unknown> => ({
  messageId: `m${i}`,
  pinnedBy: { id: byId, name: byId === 1 ? "Ed" : "Maya" },
  pinnedAt: T - i * 60_000,
  message,
});

describe("mayUnpin", () => {
  it("lets the pinner and an Admin unpin, by id, and never the admin secret", () => {
    expect(mayUnpin({ id: 1 }, { id: 1, admin: false })).toBe(true);
    expect(mayUnpin({ id: 2 }, { id: 1, admin: false })).toBe(false);
    expect(mayUnpin({ id: 2 }, { id: 1, admin: true })).toBe(true);
    expect(mayUnpin({ id: null }, { id: null, admin: true })).toBe(false);
    expect(mayUnpin({ id: 2 }, { id: undefined, admin: true })).toBe(false);
  });
});

describe("pinnedOf", () => {
  it("reads the author and text of a channel's, a Direct Message's and a conversation's message, and null for a gone one", () => {
    expect(pinnedOf({ authorName: "Maya", mine: false, text: "a" })).toEqual({ author: "Maya", text: "a" });
    expect(pinnedOf({ authorName: "Ed", mine: true, text: "b" })).toEqual({ author: "You", text: "b" });
    expect(pinnedOf({ from: { name: "Tester" }, text: "c" })).toEqual({ author: "Tester", text: "c" });
    expect(pinnedOf({ author: { name: "Sam", you: false }, text: "d" })).toEqual({ author: "Sam", text: "d" });
    expect(pinnedOf({ author: { name: "Ed", you: true }, text: "e" })).toEqual({ author: "You", text: "e" });
    expect(pinnedOf(null)).toBeNull();
    expect(pinnedOf({ text: "no author" })).toBeNull();
  });
});

describe("the pin items of a message's menu", () => {
  it("offers Pin message, Unpin message, or an Unpin that is off and says who can", () => {
    expect(pinItem(null)).toBeNull();
    expect(pinItem({ pinned: false, can: false, mayUnpin: false })).toBeNull();
    expect(pinItem({ pinned: false, can: true, mayUnpin: false })).toMatchObject({ act: "pin-message", label: "Pin message" });
    expect(pinItem({ pinned: true, can: false, mayUnpin: true })).toMatchObject({ act: "unpin-message", label: "Unpin message" });
    expect(pinItem({ pinned: true, can: false, mayUnpin: false })).toMatchObject({ act: "unpin-message", disabled: NOT_YOUR_PIN });
  });

  it("keeps Edit on and turns Delete off with the reason while your message is pinned", () => {
    const spec = messageMenu({ canChange: true }, { pinned: true, can: false, mayUnpin: true });
    expect(spec.items.map((i) => [i.label, !!i.off])).toEqual([
      ["Edit message", false],
      ["Unpin message", false],
      ["Delete message", true],
    ]);
    expect(spec.why).toBe(PINNED_WORDS);
    // A message that cannot change keeps its own reason.
    expect(messageMenu({ canChange: false, changeWhy: "Already sent." }, { pinned: true, can: false, mayUnpin: true }).why).toBe("Already sent.");
  });

  it("names another's message and puts the pin item before the sender's", () => {
    const spec = othersMenu("Maya", { pinned: false, can: true, mayUnpin: false }, { label: "Actions for Maya", items: [{ act: "message", label: "Message Maya", icon: null }] });
    expect(spec.label).toBe("Message by Maya");
    expect(spec.items.map((i) => i.label)).toEqual(["Pin message", "Message Maya"]);
  });
});

describe("ChatPinStrip", () => {
  const strip = (over: Partial<Parameters<typeof ChatPinStrip>[0]> = {}) => {
    const p = { label: "My group", items: [item(1, 1), item(2), item(3)], total: 27, me: { id: 1, admin: false }, busy: null, controls: "ch-members", onUnpin: vi.fn(), onBlocked: vi.fn(), onShowAll: vi.fn(), ...over };
    render(<ChatPinStrip {...p} />);
    return p;
  };

  it("shows nothing when nothing is pinned", () => {
    const { container } = render(<ChatPinStrip label="x" items={[]} total={0} me={{ id: 1, admin: false }} busy={null} controls="c" onUnpin={() => {}} onBlocked={() => {}} onShowAll={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names its region, counts the pins, and Show all opens the Pinned view", () => {
    const p = strip();
    const region = screen.getByRole("region", { name: "Pinned in My group" });
    expect(within(region).getByRole("status")).toHaveTextContent("Showing 3 of 27");
    const all = within(region).getByRole("button", { name: "Show all 27" });
    expect(all).toHaveAttribute("aria-controls", "ch-members");
    fireEvent.click(all);
    expect(p.onShowAll).toHaveBeenCalled();
  });

  it("shows each pin's first line with the whole text as its title, its author and who pinned it", () => {
    strip();
    const row = screen.getAllByTestId("chat-pin-row")[0]!;
    const b = row.querySelector("b")!;
    expect(b).toHaveTextContent("Text 1");
    expect(b).not.toHaveTextContent("second line");
    expect(b).toHaveAttribute("title", "Text 1\nsecond line");
    expect(row).toHaveTextContent("Maya, pinned by Ed, Dec 11 at 09:29");
  });

  it("unpins your own pin, and says who can when the pin is another's", () => {
    const p = strip();
    const [mine, theirs] = screen.getAllByTestId("chat-pin-row");
    fireEvent.click(within(mine!).getByRole("button", { name: "Unpin the message by Maya" }));
    expect(p.onUnpin).toHaveBeenCalledWith("m1");
    const off = within(theirs!).getByRole("button", { name: "Unpin the message by Maya" });
    expect(off).toHaveAttribute("aria-disabled", "true");
    expect(off).toHaveAttribute("title", NOT_YOUR_PIN);
    fireEvent.click(off);
    expect(p.onBlocked).toHaveBeenCalledWith(NOT_YOUR_PIN);
    expect(p.onUnpin).toHaveBeenCalledTimes(1);
  });

  it("lets an Admin unpin anyone's pin", () => {
    const p = strip({ me: { id: 9, admin: true } });
    fireEvent.click(within(screen.getAllByTestId("chat-pin-row")[1]!).getByRole("button", { name: /^Unpin/ }));
    expect(p.onUnpin).toHaveBeenCalledWith("m2");
  });

  it("draws a message's text as text, never markup, and says when the message is gone", () => {
    strip({ items: [item(1, 1, { authorName: "Maya", mine: false, text: '<img src=x onerror="alert(1)">' }), item(2, 2, null)], total: 2 });
    const [a, b] = screen.getAllByTestId("chat-pin-row");
    expect(a!.querySelector("img")).toBeNull();
    expect(a!.querySelector("b")).toHaveTextContent('<img src=x onerror="alert(1)">');
    expect(b).toHaveTextContent("This message is no longer here.");
    expect(b).toHaveTextContent("Message no longer here, pinned by Maya");
  });
});

describe("ChatPinnedView", () => {
  const api = (total: number, fail?: Error) => {
    const all = Array.from({ length: total }, (_, i) => item(i, i % 2 ? 1 : 2));
    const pins = vi.fn(async (_place: string, page: number, size: number) => {
      if (fail) throw fail;
      return { ok: true as const, items: all.slice((page - 1) * size, page * size), total, page, size };
    });
    return { api: { pins } as unknown as ChatApi, pins };
  };
  const place = { path: "/channels/group", owner: null, label: "My group" };
  const view = async (a: ChatApi, rev = 0) => {
    const r = render(<ChatPinnedView api={a} place={place} rev={rev} me={{ id: 1, admin: false }} busy={null} onUnpin={() => {}} onBlocked={() => {}} />);
    await flush();
    return r;
  };

  it("reads the first page at 50 rows, newest first, through the conversation's own route", async () => {
    const a = api(3);
    await view(a.api);
    expect(a.pins).toHaveBeenCalledWith("/channels/group", 1, PIN_SIZE_DEFAULT, null);
    expect(screen.getAllByTestId("chat-pinned-row").map((r) => r.querySelector("b")!.textContent)).toEqual(["Text 0", "Text 1", "Text 2"]);
  });

  it("says how to pin, with no footer, when nothing is pinned", async () => {
    await view(api(0).api);
    expect(screen.getByText("No pinned messages yet. Pin one from its menu.")).toBeInTheDocument();
    expect(document.querySelector(".pager")).toBeNull();
  });

  it("shows only the count when the pins fit the smallest page", async () => {
    await view(api(3).api);
    expect(document.querySelector(".pager")).toHaveTextContent("Showing 1–3 of 3");
    expect(screen.queryByRole("navigation", { name: "Pinned pages" })).toBeNull();
    expect(screen.queryByLabelText("Rows per page")).toBeNull();
  });

  it("pages with the compact pager and Rows per page on its own row, and a new size goes back to the first page", async () => {
    const a = api(120);
    await view(a.api);
    const nav = screen.getByRole("navigation", { name: "Pinned pages" });
    expect(nav).toHaveTextContent("1 of 3");
    fireEvent.click(within(nav).getByRole("button", { name: "Next page" }));
    await flush();
    expect(a.pins).toHaveBeenLastCalledWith("/channels/group", 2, 50, null);
    expect(screen.getByRole("navigation", { name: "Pinned pages" })).toHaveTextContent("2 of 3");
    const rows = screen.getByLabelText("Rows per page");
    expect([...(rows as HTMLSelectElement).options].map((o) => o.value)).toEqual(["25", "50", "100"]);
    fireEvent.change(rows, { target: { value: "100" } });
    await flush();
    expect(a.pins).toHaveBeenLastCalledWith("/channels/group", 1, 100, null);
    expect(screen.getByRole("navigation", { name: "Pinned pages" })).toHaveTextContent("1 of 2");
  });

  it("reads again when the chat signal moves, so a pin by anyone shows without a reload", async () => {
    const a = api(2);
    const r = await view(a.api, 0);
    expect(a.pins).toHaveBeenCalledTimes(1);
    r.rerender(<ChatPinnedView api={a.api} place={place} rev={1} me={{ id: 1, admin: false }} busy={null} onUnpin={() => {}} onBlocked={() => {}} />);
    await flush();
    expect(a.pins).toHaveBeenCalledTimes(2);
  });

  it("says when the pins could not be read", async () => {
    const { RespondError } = await import("../respondApi");
    await view(api(0, new RespondError(403, { ok: false, error: "You are not in this conversation." })).api);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not read the pins: You are not in this conversation. It reads again when something changes.");
  });

  it("drops the last conversation's pins at once when the place changes, and a failed read of the new one shows none of them", async () => {
    const { RespondError } = await import("../respondApi");
    let release: (() => void) | null = null;
    const pins = vi.fn(async (path: string, page: number, size: number) => {
      if (path === "/channels/group") return { ok: true as const, items: [item(0), item(1)], total: 2, page, size };
      // The other conversation's read waits, then is refused.
      await new Promise<void>((r) => (release = r));
      throw new RespondError(403, { ok: false, error: "You are not in this conversation." });
    });
    const a = { pins } as unknown as ChatApi;
    const r = await view(a);
    expect(screen.getAllByTestId("chat-pinned-row")).toHaveLength(2);
    const other = { path: "/dm/1/2", owner: null, label: "Maya" };
    r.rerender(<ChatPinnedView api={a} place={other} rev={0} me={{ id: 1, admin: false }} busy={null} onUnpin={() => {}} onBlocked={() => {}} />);
    await flush();
    // While the new read is out, the old conversation's pins are not shown under the new name.
    expect(screen.queryAllByTestId("chat-pinned-row")).toHaveLength(0);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    release!();
    await flush();
    expect(screen.queryAllByTestId("chat-pinned-row")).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Could not read the pins: You are not in this conversation.");
  });
});
