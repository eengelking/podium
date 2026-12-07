// Admin > Archived channels (#1511, mockup/podium-group-channels.html): the list, its search, sort and pages, the unarchive dialog and its refusal, and the line Delete group now carries.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminView } from "./AdminView";
import { fakeServer } from "./fakeAdmin";
import type { ArchivedChannelRow } from "./adminApi";

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("EventSource", QuietSource);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Server = ReturnType<typeof fakeServer>;
const row = (id: number, group: string, over: Partial<ArchivedChannelRow> = {}): ArchivedChannelRow => ({
  id, name: `${group}-${1_800_000_000_000 + id}`, group, archivedAt: 1_800_000_000_000 + id, archivedById: 5, archivedByName: "Dana", people: 3, messages: 12, ...over,
});

async function open(tweak: (s: Server) => void = () => {}) {
  const s = fakeServer({ unlocked: true, people: 0 });
  s.groups.push({ id: 1, name: "Administrators", builtIn: true });
  tweak(s);
  render(<AdminView />);
  const nav = within(await screen.findByRole("navigation", { name: "Admin sections" }));
  fireEvent.click(nav.getByRole("button", { name: /^Archived channels/ }));
  await screen.findByRole("heading", { level: 1, name: "Archived channels" });
  return s;
}
const table = () => screen.findByRole("table", { name: "Archived channels" });
const names = (t: HTMLElement) => within(t).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1]!.textContent);
const dialog = () => within(screen.getByRole("dialog"));

describe("Admin > Archived channels", () => {
  it("sits under People and access beside Groups, with its lead and the count in the menu", async () => {
    await open((s) => (s.archived = [row(2, "crew"), row(3, "docs")]));
    expect(screen.getByText(/The channels of deleted groups\. Each keeps its messages/)).toBeInTheDocument();
    const nav = within(screen.getByRole("navigation", { name: "Admin sections" }));
    const group = within(nav.getByRole("group", { name: "People and access" }));
    expect(group.getAllByRole("button").map((b) => b.textContent)).toEqual(expect.arrayContaining(["Archived channels2"]));
    await table();
    expect(nav.getByRole("button", { name: /^Archived channels/ })).toHaveTextContent("2");
    expect(document.title).toBe("Archived channels - Podium admin");
  });

  it("lists each channel with its names, who archived it and when, and the counts, and no message", async () => {
    await open((s) => (s.archived = [row(2, "crew", { people: 1, messages: 4 })]));
    const t = within(await table());
    expect(t.getAllByRole("columnheader").map((h) => h.textContent?.trim())).toEqual(["Name as archived", "Group", "Archived↓", "People then", "Messages", "Actions"]);
    const cells = t.getAllByRole("row")[1]!;
    expect(within(cells).getAllByRole("cell").map((c) => c.textContent)).toEqual(["crew-1800000000002", "crew", expect.stringMatching(/ by Dana$/), "1", "4", "Unarchive"]);
    expect(screen.getByText("Showing 1 to 1 of 1")).toBeInTheDocument();
  });

  it("says there is none when nothing is archived, and has no search", async () => {
    await open();
    expect(await screen.findByText("No archived channels.")).toBeInTheDocument();
    expect(screen.getByText(/A group channel is archived when its group is deleted/)).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });

  it("searches by either name from page one, says so when nothing matches, and clears", async () => {
    await open((s) => (s.archived = [row(2, "design"), row(3, "docs-team")]));
    await table();
    const box = screen.getByRole("searchbox", { name: "Search by name" });
    fireEvent.change(box, { target: { value: "DOC" } });
    await waitFor(() => expect(screen.queryByText("design")).not.toBeInTheDocument(), { timeout: 2000 });
    expect(names(await table())).toEqual(["docs-team"]);
    fireEvent.change(box, { target: { value: "zzzz" } });
    expect(await screen.findByText(/No archived channel matches/, undefined, { timeout: 2000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toEqual(["docs-team", "design"]));
    expect(screen.getByRole("searchbox", { name: "Search by name" })).toHaveValue("");
  });

  it("sorts newest first, and by a column when its heading is pressed", async () => {
    await open((s) => (s.archived = [row(2, "bravo", { messages: 9 }), row(3, "alpha", { messages: 1 }), row(4, "charlie", { messages: 5 })]));
    expect(names(await table())).toEqual(["charlie", "alpha", "bravo"]);
    fireEvent.click(screen.getByRole("button", { name: "Group" }));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toEqual(["alpha", "bravo", "charlie"]));
    fireEvent.click(screen.getByRole("button", { name: "Messages" }));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toEqual(["alpha", "charlie", "bravo"]));
    expect(screen.getByRole("columnheader", { name: "Messages" })).toHaveAttribute("aria-sort", "ascending");
  });

  it("pages by the size chosen, and reads the next page", async () => {
    await open((s) => (s.archived = Array.from({ length: 30 }, (_, i) => row(i + 2, `ch-${String(i).padStart(2, "0")}`))));
    expect(names(await table())).toHaveLength(25);
    expect(screen.getByText("Showing 1 to 25 of 30")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("Showing 26 to 30 of 30")).toBeInTheDocument());
    expect(names(screen.getByRole("table", { name: "Archived channels" }))).toHaveLength(5);
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await waitFor(() => expect(screen.getByText("Showing 1 to 30 of 30")).toBeInTheDocument());
  });

  it("steps back to the new last page when unarchiving the only row of the last page, and does not say none while channels remain", async () => {
    const s = await open((x) => (x.archived = Array.from({ length: 26 }, (_, i) => row(i + 2, `ch-${String(i).padStart(2, "0")}`))));
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("Showing 26 to 26 of 26")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Unarchive ch-00-1800000000002" }));
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    await waitFor(() => expect(s.calls).toContain("POST /archived-channels/2/unarchive"));
    await waitFor(() => expect(screen.getByText("Showing 1 to 25 of 25")).toBeInTheDocument());
    expect(screen.queryByText("No archived channels.")).not.toBeInTheDocument();
    expect(names(screen.getByRole("table", { name: "Archived channels" }))).toHaveLength(25);
  });

  it("asks before it unarchives, says who is told, and brings the channel back under its name", async () => {
    const s = await open((x) => (x.archived = [row(2, "crew", { people: 2, messages: 1 })]));
    await table();
    const opener = screen.getByRole("button", { name: "Unarchive crew-1800000000002" });
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Unarchive crew-1800000000002?" })).toBeInTheDocument();
    expect(dialog().getByText(/with its 1 message and its membership lines/)).toBeInTheDocument();
    expect(dialog().getByText(/All Admins and the 2 people who were in it when it was archived/)).toBeInTheDocument();
    expect(dialog().getByText(/a callout in podium-reporter, never sent to the model/)).toBeInTheDocument();
    // Nothing has changed yet, and Cancel closes it.
    expect(s.archived).toHaveLength(1);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive crew-1800000000002" }));
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    expect(await screen.findByText("No archived channels.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(s.calls).toContain("POST /archived-channels/2/unarchive");
    expect(s.groups.map((g) => g.name)).toContain("crew");
  });

  it("refuses while the name is used, with the reason in the dialog, and does not ask again", async () => {
    const s = await open((x) => {
      x.archived = [row(2, "crew")];
      x.groups.push({ id: 9, name: "crew" });
    });
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive crew-1800000000002" }));
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Cannot unarchive. The name crew is used by another group or channel. Rename that group in Admin > Groups, or the channel that has the name in Chat, then try again.");
    const calls = () => s.calls.filter((c) => c === "POST /archived-channels/2/unarchive").length;
    expect(calls()).toBe(1);
    const go = dialog().getByRole("button", { name: "Unarchive channel" });
    expect(go).toHaveAttribute("aria-disabled", "true");
    expect(go).toHaveAccessibleDescription(/Cannot unarchive/);
    fireEvent.click(go);
    expect(calls()).toBe(1);
    expect(s.archived).toHaveLength(1);
    // The list is as it was behind the dialog.
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(names(await table())).toEqual(["crew"]);
  });

  it("shows another refusal as the server words it, and a failure of the server as nothing changed", async () => {
    const s = await open((x) => (x.archived = [row(2, "crew")]));
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Unarchive crew-1800000000002" }));
    s.groupError = { status: 404, error: "That channel is not archived" };
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That channel is not archived");
    s.groupError = { status: 500, error: "HTTP 500" };
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not unarchive crew (HTTP 500). Nothing was changed."));
    expect(s.archived).toHaveLength(1);
  });

  it("says when the list cannot be loaded", async () => {
    await open((s) => (s.listsFail = true));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the archived channels");
  });
});

describe("Delete group", () => {
  it("says the channel is archived with the group and can be unarchived, for a group that has one", async () => {
    const s = fakeServer({ unlocked: true, people: 2 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true }, { id: 2, name: "crew" }, { id: 3, name: "solo", channel: false });
    s.people[0]!.groupIds = [2];
    s.people[1]!.groupIds = [2];
    render(<AdminView />);
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Admin sections" })).getByRole("button", { name: /^Groups/ }));
    await screen.findByRole("table", { name: "Groups" });
    fireEvent.click(screen.getByRole("button", { name: "Delete the group crew" }));
    expect(await screen.findByText(/Its channel is archived with it, and keeps its messages\. An Admin can unarchive it from Archived channels\./)).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete the group solo" }));
    await screen.findByRole("dialog");
    await waitFor(() => expect(dialog().getByRole("button", { name: "Delete group" })).toBeEnabled());
    expect(screen.queryByText(/Its channel is archived with it/)).not.toBeInTheDocument();
  });
});
