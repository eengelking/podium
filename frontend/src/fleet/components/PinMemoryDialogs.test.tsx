// The questions a pin and an unpin ask (#1515), and the Admin's assignment of a departed person's pins: counts only, the choices each case offers, and the server's words for a refusal.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { PinChooseDialog, UnpinDialog, asksForProject, unpinAsks } from "./PinMemoryDialogs";
import { PinMemoryChip } from "./ChatPins";
import { DepartedPins } from "../admin/DepartedPins";
import { memoriesApi, RespondError } from "../respondApi";
import type { PinMemoryInfo } from "../chatData";
import type { AdminApi } from "../admin/adminApi";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const flush = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

const INFO: PinMemoryInfo = { ok: true, holds: "personal", project: null, maintainer: false, shared: false, counts: { versions: 3, resources: 2, links: 4, references: 6 }, related: true, pinnedBy: { id: 1, name: "Maya" } };

describe("where a pin asks (#1515)", () => {
  it("asks for a project in General, a public channel and a group channel, and nowhere else", () => {
    expect(["/channels/general", "/channels/ops", "/group-channels/3"].map(asksForProject)).toEqual([true, true, true]);
    expect(["/channels/group", "/conversations/c1", "/dm/a/b"].map(asksForProject)).toEqual([false, false, false]);
  });

  it("asks on an unpin only when there is a choice: another's pin, a project memory, or a memory that holds more", () => {
    expect(unpinAsks(INFO, true)).toBe(true);
    expect(unpinAsks({ ...INFO, related: false }, true)).toBe(false);
    expect(unpinAsks({ ...INFO, holds: "request" }, true)).toBe(false);
    expect(unpinAsks({ ...INFO, holds: "nothing" }, true)).toBe(false);
    expect(unpinAsks({ ...INFO, holds: "project", related: false }, true)).toBe(true);
    expect(unpinAsks({ ...INFO, related: false }, false)).toBe(true);
  });

  it("says what a pin holds in its chip, and nothing for a pin from before", () => {
    const { container, rerender } = render(<PinMemoryChip state="shared" />);
    expect(container).toHaveTextContent("Shared memory");
    // How many people read a shared one, as the board's "Shared memory, 2 people".
    rerender(<PinMemoryChip state="shared" people={2} />);
    expect(container).toHaveTextContent(/^Shared memory, 2 people$/);
    rerender(<PinMemoryChip state="shared" people={1} />);
    expect(container).toHaveTextContent(/^Shared memory, 1 person$/);
    // A request that waits: beside the message, the short chip; in a pinned row, the board's badge with a clock.
    rerender(<PinMemoryChip state="request" />);
    expect(container).toHaveTextContent(/^Waiting for a project$/);
    expect(container.querySelector(".chip")).not.toBeNull();
    rerender(<PinMemoryChip state="request" project="garden-api" />);
    expect(container).toHaveTextContent(/^Waiting for garden-api$/);
    rerender(<PinMemoryChip state="request" project="garden-api" row />);
    expect(container).toHaveTextContent("Waiting for garden-api's maintainers");
    expect(container.querySelector(".badge.soon svg")).not.toBeNull();
    rerender(<PinMemoryChip state="request" row />);
    expect(container).toHaveTextContent("Waiting for a project's maintainers");
    rerender(<PinMemoryChip state="memory" project="garden-api" />);
    expect(container).toHaveTextContent("garden-api memory");
    rerender(<PinMemoryChip state="memory" project={null} />);
    expect(container).toHaveTextContent("Personal memory");
    rerender(<PinMemoryChip state={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("the pin question (#1515)", () => {
  it("lists the person's projects and Just me, and sends nothing until one is chosen", async () => {
    vi.spyOn(memoriesApi, "overview").mockResolvedValue({ ok: true, projects: [{ id: 4, name: "garden-api", maintainer: false, personal: 0, shared: 0 }, { id: 5, name: "docs", maintainer: true, personal: 0, shared: 0 }], global: 0, trash: 0 });
    const onPin = vi.fn();
    render(<PinChooseDialog where="General" busy={false} error={null} onPin={onPin} onClose={() => {}} />);
    await flush();
    const send = screen.getByTestId("chat-pin-send");
    expect(send).toHaveTextContent("Send request");
    expect(screen.getByText("Choose a project first, or Just me.")).toBeInTheDocument();
    fireEvent.click(send);
    expect(onPin).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("chat-pin-project"), { target: { value: "5" } });
    expect(send).toHaveTextContent("Pin and add to the project");
    fireEvent.change(screen.getByTestId("chat-pin-project"), { target: { value: "4" } });
    fireEvent.click(send);
    expect(onPin).toHaveBeenCalledWith(4);
    fireEvent.change(screen.getByTestId("chat-pin-project"), { target: { value: "me" } });
    expect(send).toHaveTextContent("Pin as my memory");
    fireEvent.click(send);
    expect(onPin).toHaveBeenLastCalledWith("me");
  });

  it("still offers Just me when the projects cannot be read, and shows a refusal inside the dialog", async () => {
    vi.spyOn(memoriesApi, "overview").mockRejectedValue(new RespondError(403, { error: "Sign in with your own name." }));
    render(<PinChooseDialog where="ops" busy={false} error="Nothing was pinned: the message looks like it holds a secret (AWS access key)." onPin={() => {}} onClose={() => {}} />);
    await flush();
    expect(screen.getByText("Sign in with your own name.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("AWS access key");
    expect(within(screen.getByTestId("chat-pin-project")).getByRole("option", { name: "Just me" })).toBeInTheDocument();
  });
});

describe("the unpin question (#1515)", () => {
  const show = (info: PinMemoryInfo, mine = true) => {
    const onUnpin = vi.fn();
    render(<UnpinDialog info={info} where="release-cutter" pinnedBy="Maya" mine={mine} busy={false} error={null} onUnpin={onUnpin} onClose={() => {}} />);
    return onUnpin;
  };

  it("shows the counts and offers Keep as the primary choice and Delete as the danger one", () => {
    const onUnpin = show(INFO);
    expect(screen.getByTestId("chat-unpin-counts")).toHaveTextContent("Versions3Attached resources2Links to other memories4References from its text6");
    expect(screen.getByTestId("chat-unpin-keep")).toHaveClass("pri");
    expect(screen.getByTestId("chat-unpin-delete")).toHaveClass("bad");
    fireEvent.click(screen.getByTestId("chat-unpin-keep"));
    expect(onUnpin).toHaveBeenCalledWith("keep");
    fireEvent.click(screen.getByTestId("chat-unpin-delete"));
    expect(onUnpin).toHaveBeenLastCalledWith("delete");
  });

  it("lets a pinner who does not maintain the project only keep it or ask, and a maintainer delete it", () => {
    const onUnpin = show({ ...INFO, holds: "project", project: "garden-api" });
    expect(screen.getByText(/only its maintainers manage it/)).toBeInTheDocument();
    expect(screen.queryByTestId("chat-unpin-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-unpin-ask"));
    expect(onUnpin).toHaveBeenCalledWith("ask");
    cleanup();
    show({ ...INFO, holds: "project", project: "garden-api", maintainer: true });
    expect(screen.getByTestId("chat-unpin-delete")).toBeInTheDocument();
  });

  it("tells an Admin the pinner is told and the memory stays, with no counts", () => {
    const onUnpin = show({ ...INFO, counts: null }, false);
    expect(screen.getByRole("alertdialog", { name: "Unpin Maya's pin?" })).toHaveTextContent("Maya is told that you removed it, in the console and in podium-reporter");
    expect(screen.queryByTestId("chat-unpin-counts")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-unpin-yes"));
    expect(onUnpin).toHaveBeenCalledWith(undefined);
  });
});

describe("Admin > People, the pins of people who left (#1515)", () => {
  const PATH = (from: number) => `/chat/admin/pins/departed/${from}/recipients`;
  /** The search-to-pick list, as the server answers it: Ines reads where the pins are, Priya does not. */
  const picks = () => vi.fn(async () => ({ total: 2, rows: [{ id: 2, name: "Ines", canRead: true }, { id: 3, name: "Priya", canRead: false }] })) as unknown as AdminApi & ReturnType<typeof vi.fn>;
  it("shows nothing when nobody left with pins", async () => {
    const { container } = render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people: [] })), assignPins: vi.fn(), pinRecipientsPath: PATH }} />);
    await flush();
    expect(container).toBeEmptyDOMElement();
  });

  it("lists them with counts only, searches everyone for who takes them, lists one who cannot read where they are off, and assigns to the person chosen", async () => {
    let people = [{ personId: 7, name: "Boris", why: "deleted" as const, pins: 3, memories: 2 }];
    const assignPins = vi.fn(async () => ((people = []), { ok: true as const, pins: 3, memories: 2 }));
    const pick = picks();
    render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people })), assignPins, pinRecipientsPath: PATH }} pick={pick} />);
    await flush();
    expect(screen.getByTestId("admin-departed-pins")).toHaveTextContent("BorisDeleted3 pins, with 2 memories");
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    // A server that names no places: the counts alone.
    expect(screen.getByTestId("admin-departed-pins-where")).toHaveTextContent(/^Pins held3, with 2 memories$/);
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    expect(assignPins).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: "Assign to" }), { target: { value: "i" } });
    await flush();
    // The search reads everyone, by the departed person's id, not the page of people in view.
    expect(pick).toHaveBeenLastCalledWith("GET", "/chat/admin/pins/departed/7/recipients?q=i");
    const off = screen.getByRole("option", { name: /Priya/ });
    expect(off).toHaveAttribute("aria-disabled", "true");
    expect(off).toHaveTextContent("Cannot read a conversation these pins are in");
    fireEvent.click(off);
    expect(screen.queryByTestId("admin-departed-pins-chosen")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /Ines/ }));
    expect(screen.getByTestId("admin-departed-pins-chosen")).toHaveTextContent("To Ines.");
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    await flush();
    expect(assignPins).toHaveBeenCalledWith(7, 2);
    expect(screen.getByRole("status")).toHaveTextContent("Gave 3 pins and 2 memories of Boris to Ines. Ines and every Admin were told.");
  });

  it("names where the pins are as the board does, only the places this Admin reads, and counts the rest (#1647)", async () => {
    const places = [{ name: "data-ml", kind: "group" as const }, { name: "release-notes", kind: "public" as const }];
    const people = [{ personId: 7, name: "Boris", why: "left" as const, pins: 3, memories: 3, places, elsewhere: 1 }];
    const pick = vi.fn(async () => ({ total: 2, rows: [{ id: 2, name: "Ines", canRead: true, cannot: [], cannotElsewhere: 0 }, { id: 3, name: "Priya", canRead: false, cannot: ["data-ml"], cannotElsewhere: 2 }] })) as unknown as AdminApi;
    render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people })), assignPins: vi.fn(), pinRecipientsPath: PATH }} pick={pick} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    expect(screen.getByTestId("admin-departed-pins-where")).toHaveTextContent("Pins held3, with 3 memoriesIndata-ml (private group channel), release-notes (public channel), a place you do not read");
    fireEvent.change(screen.getByRole("combobox", { name: "Assign to" }), { target: { value: "i" } });
    await flush();
    expect(screen.getByRole("option", { name: /Ines/ })).toHaveTextContent("Can read data-ml, release-notes and a place you do not read");
    expect(screen.getByRole("option", { name: /Priya/ })).toHaveTextContent("Cannot read data-ml and 2 places you do not read");
  });

  it("says only how many places when this Admin reads none of them, and a place that is gone", async () => {
    const people = [
      { personId: 7, name: "Boris", why: "left" as const, pins: 1, memories: 1, places: [], elsewhere: 2 },
      { personId: 8, name: "Kim", why: "deleted" as const, pins: 1, memories: 1, places: [{ name: "your conversation with Ed", kind: "conversation" as const }], elsewhere: 0 },
    ];
    const pick = vi.fn(async () => ({ total: 1, rows: [{ id: 2, name: "Ines", canRead: true, cannot: [], cannotElsewhere: 0 }] })) as unknown as AdminApi;
    render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people })), assignPins: vi.fn(), pinRecipientsPath: PATH }} pick={pick} />);
    await flush();
    fireEvent.click(screen.getAllByRole("button", { name: "Assign…" })[0]!);
    expect(screen.getByTestId("admin-departed-pins-where")).toHaveTextContent("In2 places you do not read");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Assign…" })[1]!);
    expect(screen.getByTestId("admin-departed-pins-where")).toHaveTextContent("Inyour conversation with Ed");
    fireEvent.change(screen.getByRole("combobox", { name: "Assign to" }), { target: { value: "i" } });
    await flush();
    expect(screen.getByRole("option", { name: /Ines/ })).toHaveTextContent("Can read your conversation with Ed");
  });

  it("keeps the dialog open with the server's words when the assignment is refused, and says when the search fails", async () => {
    const assignPins = vi.fn(async () => {
      throw new RespondError(409, { error: "Ines cannot read every conversation these pins are in. Choose someone who can." });
    });
    render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people: [{ personId: 7, name: "Boris", why: "left" as const, pins: 1, memories: 1 }] })), assignPins, pinRecipientsPath: PATH }} pick={picks()} />);
    await flush();
    expect(screen.getByTestId("admin-departed-pins")).toHaveTextContent("Can no longer read where they pinned");
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Assign to" }), { target: { value: "Ines" } });
    await flush();
    fireEvent.click(screen.getByRole("option", { name: /Ines/ }));
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Ines cannot read every conversation these pins are in.");
    cleanup();
    const broken = vi.fn(async () => {
      throw new RespondError(403, { error: "Only an Admin sees who may take the pins of a person who left." });
    }) as unknown as AdminApi;
    render(<DepartedPins api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people: [{ personId: 7, name: "Boris", why: "left" as const, pins: 1, memories: 1 }] })), assignPins, pinRecipientsPath: PATH }} pick={broken} />);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Assign to" }), { target: { value: "x" } });
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Could not search");
  });
});
