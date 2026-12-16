// The questions a pin and an unpin ask (#1515), and the Admin's assignment of a departed person's pins: counts only, the choices each case offers, and the server's words for a refusal.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { PinChooseDialog, UnpinDialog, asksForProject, unpinAsks } from "./PinMemoryDialogs";
import { PinMemoryChip } from "./ChatPins";
import { DepartedPins } from "../admin/DepartedPins";
import { memoriesApi, RespondError } from "../respondApi";
import type { PinMemoryInfo } from "../chatData";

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
    rerender(<PinMemoryChip state="request" />);
    expect(container).toHaveTextContent("Waiting for a project's maintainers");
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
  it("shows nothing when nobody left with pins", async () => {
    const { container } = render(<DepartedPins people={[]} api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people: [] })), assignPins: vi.fn() }} />);
    await flush();
    expect(container).toBeEmptyDOMElement();
  });

  it("lists them with counts only, and assigns their pins to the person chosen", async () => {
    let people = [{ personId: 7, name: "Boris", why: "deleted" as const, pins: 3, memories: 2 }];
    const assignPins = vi.fn(async () => ((people = []), { ok: true as const, pins: 3, memories: 2 }));
    render(<DepartedPins people={[{ id: 2, name: "Ines" }]} api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people })), assignPins }} />);
    await flush();
    expect(screen.getByTestId("admin-departed-pins")).toHaveTextContent("BorisDeleted3 pins, with 2 memories");
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    expect(assignPins).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("admin-departed-pins-to"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    await flush();
    expect(assignPins).toHaveBeenCalledWith(7, 2);
    expect(screen.getByRole("status")).toHaveTextContent("Gave 3 pins and 2 memories of Boris to Ines. Ines was told.");
  });

  it("keeps the dialog open with the server's words when the assignment is refused", async () => {
    const assignPins = vi.fn(async () => {
      throw new RespondError(404, { error: "This person has no pins left to give." });
    });
    render(<DepartedPins people={[{ id: 2, name: "Ines" }]} api={{ departedPinners: vi.fn(async () => ({ ok: true as const, people: [{ personId: 7, name: "Boris", why: "left" as const, pins: 1, memories: 1 }] })), assignPins }} />);
    await flush();
    expect(screen.getByTestId("admin-departed-pins")).toHaveTextContent("Can no longer read where they pinned");
    fireEvent.click(screen.getByRole("button", { name: "Assign…" }));
    fireEvent.change(screen.getByTestId("admin-departed-pins-to"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("admin-departed-pins-assign"));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("This person has no pins left to give.");
  });
});
