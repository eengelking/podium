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
  id, name: `${group}-${1_800_000_000_000 + id}`, group, archivedAt: 1_800_000_000_000 + id, archivedById: 5, archivedByName: "Dana", people: 3, messages: 12, request: null, ...over,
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
/** A menu item of one row's Actions menu: the menu is in the page whether or not it is open. */
const item = (name: string, label: string) => within(screen.getByText(name, { selector: ".mono" }).closest("tr")!).getByRole("menuitem", { name: label });

describe("Admin > Archived channels", () => {
  it("sits under People and access beside Groups, with its lead and the count in the menu", async () => {
    await open((s) => (s.archived = [row(2, "crew"), row(3, "docs")]));
    expect(screen.getByText(/The channels of deleted groups\. Each keeps its messages/)).toBeInTheDocument();
    const nav = within(screen.getByRole("navigation", { name: "Admin sections" }));
    const group = within(nav.getByRole("group", { name: "People and access" }));
    // The menu is drawn before the list's answer, and the count comes with the answer (#1588).
    await waitFor(() => expect(group.getAllByRole("button").map((b) => b.textContent)).toEqual(expect.arrayContaining(["Archived channels2"])));
    await table();
    expect(nav.getByRole("button", { name: /^Archived channels/ })).toHaveTextContent("2");
    expect(document.title).toBe("Archived channels - Podium admin");
  });

  it("lists a group with no channel (#1433) with no name of who archived it and no empty \"by\"", async () => {
    await open((s) => (s.archived = [row(2, "garden", { archivedById: null, archivedByName: "", messages: 0, people: 1 })]));
    const t = within(await table());
    expect(t.getByText("a group with no channel")).toBeInTheDocument();
    expect(t.queryByText(/^by\s*$/)).toBeNull();
  });

  it("lists each channel with its names, who archived it and when, and the counts, and no message", async () => {
    await open((s) => (s.archived = [row(2, "crew", { people: 1, messages: 4 })]));
    const t = within(await table());
    expect(t.getAllByRole("columnheader").map((h) => h.textContent?.trim())).toEqual(["Name as archived", "Group", "Archived↓", "People", "Messages", "Actions"]);
    const cells = t.getAllByRole("row")[1]!;
    const cell = within(cells).getAllByRole("cell");
    expect(cell.slice(0, 5).map((c) => c.textContent)).toEqual(["crew-1800000000002", "crew", expect.stringMatching(/by Dana$/), "1", "4"]);
    // The Archived cell is two lines: the time, then who.
    expect(cell[2]!.querySelector(".hint")).toHaveTextContent("by Dana");
    expect(cell[5]).toHaveTextContent(/^Actions/);
    expect(screen.queryByText(/^Showing \d+ to /)).toBeNull();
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
    const box = screen.getByRole("searchbox", { name: "Search channels" });
    fireEvent.change(box, { target: { value: "DOC" } });
    await waitFor(() => expect(screen.queryByText("design")).not.toBeInTheDocument(), { timeout: 2000 });
    expect(names(await table())).toEqual(["docs-team"]);
    fireEvent.change(box, { target: { value: "zzzz" } });
    expect(await screen.findByText(/No archived channel matches/, undefined, { timeout: 2000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toEqual(["docs-team", "design"]));
    expect(screen.getByRole("searchbox", { name: "Search channels" })).toHaveValue("");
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
    fireEvent.click(item("ch-00-1800000000002", "Unarchive"));
    fireEvent.click(dialog().getByRole("button", { name: "Unarchive channel" }));
    await waitFor(() => expect(s.calls).toContain("POST /archived-channels/2/unarchive"));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toHaveLength(25));
    expect(screen.queryByText("No archived channels.")).not.toBeInTheDocument();
    expect(screen.queryByText(/^Showing \d+ to /)).toBeNull();
  });

  it("asks before it unarchives, says who is told, and brings the channel back under its name", async () => {
    const s = await open((x) => (x.archived = [row(2, "crew", { people: 2, messages: 1 })]));
    await table();
    const opener = item("crew-1800000000002", "Unarchive");
    fireEvent.click(opener);
    expect(screen.getByRole("dialog", { name: "Unarchive crew-1800000000002?" })).toBeInTheDocument();
    expect(dialog().getByText(/with its 1 message and its membership lines/)).toBeInTheDocument();
    expect(dialog().getByText(/All Admins and the 2 people who were in it when it was archived/)).toBeInTheDocument();
    expect(dialog().getByText(/a callout in podium-reporter, never sent to the model/)).toBeInTheDocument();
    // Nothing has changed yet, and Cancel closes it.
    expect(s.archived).toHaveLength(1);
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(item("crew-1800000000002", "Unarchive"));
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
    fireEvent.click(item("crew-1800000000002", "Unarchive"));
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
    fireEvent.click(item("crew-1800000000002", "Unarchive"));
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

// The permanent delete (#1496, mockup/podium-delete-archived-channel.html): the Actions menu, the request's state in the name cell, and the three questions.
describe("Permanent delete", () => {
  const DAY = 86_400_000;
  const NEEDS = "Needs a named Admin. The admin secret cannot ask for or approve a delete.";
  /** Three named Admins (person-000 is 1) and the signed-in Admin, who is person `me` or the admin secret (null). */
  const admins = (n: number, me: number | null) => (s: Server) => {
    for (const p of s.people.slice(0, n)) p.groupIds = [1];
    s.me = me;
  };
  const asked = (over: Partial<NonNullable<ArchivedChannelRow["request"]>> = {}): NonNullable<ArchivedChannelRow["request"]> => ({
    state: "open", requestedAt: Date.now() - 2 * DAY, requestedById: 1, requestedByName: "person-000", expiresAt: Date.now() + 5 * DAY, endedAt: null, endedById: null, endedByName: null, adminsAtStart: 3,
    approved: [{ id: 1, name: "person-000" }], pending: [{ id: 2, name: "person-001" }, { id: 3, name: "person-002" }], ...over,
  });
  const NAME = "crew-1800000000002";
  const fakeOpen = async (n: number, me: number | null, request: ArchivedChannelRow["request"] = null) => {
    const s = fakeServer({ unlocked: true, people: 3 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    admins(n, me)(s);
    s.archived = [row(2, "crew", { request })];
    render(<AdminView />);
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Admin sections" })).getByRole("button", { name: /^Archived channels/ }));
    await table();
    return s;
  };
  const disabledOf = (label: string) => expect((item(NAME, label) as HTMLButtonElement).disabled);
  const settled = (label: string, on: boolean) => waitFor(() => expect((item(NAME, label) as HTMLButtonElement).disabled).toBe(!on));

  it("has one Actions menu per row, in two groups, with an item that does not apply shown off and its reason beside it", async () => {
    await fakeOpen(3, 1);
    await settled("Request permanent delete", true);
    const row2 = within(screen.getByText(NAME, { selector: ".mono" }).closest("tr")!);
    expect(row2.getByRole("group", { name: "Channel" })).toBeInTheDocument();
    expect(row2.getByRole("group", { name: "Permanent delete" })).toBeInTheDocument();
    expect(row2.getByText("Actions", { selector: "summary" })).toHaveAccessibleName(`Actions for ${NAME}`);
    disabledOf("Unarchive").toBe(false);
    disabledOf("Approve").toBe(true);
    disabledOf("Refuse").toBe(true);
    disabledOf("Cancel request").toBe(true);
    // A reason is in the page for each, named by the item's Tip.
    expect(row2.getAllByText("No request is open.")).toHaveLength(3);
    expect(item(NAME, "Approve").closest(".tip")).toHaveAccessibleDescription("No request is open.");
    expect(item(NAME, "Cancel request").closest(".tip")).toHaveAccessibleDescription("No request is open.");
  });

  it("turns the asking, approving and refusing off for the admin secret, with the reason, and Cancel for who did not ask", async () => {
    const s = await fakeOpen(3, null, asked());
    await waitFor(() => expect(s.calls).toContain("GET /session"));
    await settled("Approve", false);
    disabledOf("Request permanent delete").toBe(true);
    disabledOf("Refuse").toBe(true);
    disabledOf("Cancel request").toBe(true);
    expect(item(NAME, "Approve").closest(".tip")).toHaveAccessibleDescription(NEEDS);
    expect(item(NAME, "Cancel request").closest(".tip")).toHaveAccessibleDescription("Only the Admin who asked can cancel it.");
    expect(item(NAME, "Request permanent delete").closest(".tip")).toHaveAccessibleDescription("A request is already open.");
    expect(item(NAME, "Unarchive").closest(".tip")).toHaveAccessibleDescription("Off while a delete request is open.");
  });

  it("gives the admin secret no way to ask, with no request open", async () => {
    await fakeOpen(3, null);
    await waitFor(() => expect(item(NAME, "Request permanent delete").closest(".tip")).toHaveAccessibleDescription(NEEDS));
    disabledOf("Approve").toBe(true);
    expect(item(NAME, "Approve").closest(".tip")).toHaveAccessibleDescription("No request is open.");
  });

  it("says Delete permanently when this Admin is the only one, asks once, and the row is gone with the answer in the status line", async () => {
    const s = await fakeOpen(1, 1);
    await settled("Delete permanently", true);
    fireEvent.click(item(NAME, "Delete permanently"));
    expect(dialog().getByRole("heading", { name: `Delete ${NAME} permanently?` })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("You are the only Admin, so your approval is enough. It is deleted when you confirm. The Admin log records that no other Admin existed.");
    expect(dialog().getByText(/Its 12 messages, its membership lines, its acknowledgements and its memberships\./)).toBeInTheDocument();
    expect(dialog().getByText("The group id and the spend history under it.")).toBeInTheDocument();
    expect(dialog().getByText("The Admin log records it.")).toBeInTheDocument();
    expect(dialog().queryByText("How it ends")).toBeNull();
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(s.calls).not.toContain(`POST /archived-channels/2/delete-request`);
    fireEvent.click(item(NAME, "Delete permanently"));
    fireEvent.click(dialog().getByRole("button", { name: "Delete permanently" }));
    expect(await screen.findByText("No archived channels.")).toBeInTheDocument();
    expect(s.calls).toContain("POST /archived-channels/2/delete-request");
    expect(screen.getByText(`${NAME} was permanently deleted.`)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks every Admin with three of them: what is removed, what stays, who is told, how it ends, and then shows the request pending", async () => {
    const s = await fakeOpen(3, 1);
    await settled("Request permanent delete", true);
    fireEvent.click(item(NAME, "Request permanent delete"));
    expect(dialog().getByRole("heading", { name: `Delete ${NAME} permanently?` })).toBeInTheDocument();
    expect(dialog().getByText("This asks every Admin to approve. Nothing is deleted until all 3 have approved. Your request counts as your approval.")).toBeInTheDocument();
    expect(dialog().getByText(/One refusal ends the request\. With no answer it lapses after 7 days and deletes nothing, and it can be asked again\. While it is open, this channel cannot be unarchived\./)).toBeInTheDocument();
    expect(dialog().getByText(/All 3 Admins, now and again at each answer, a lapse and the delete\. Each sees a notice in the lower-right corner of the console and a callout in podium-reporter, never sent to the model\./)).toBeInTheDocument();
    expect(dialog().getByText("It cannot be undone, and it cannot be unarchived.")).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: "Request permanent delete" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(s.calls).toContain("POST /archived-channels/2/delete-request");
    expect(screen.getByText(`You asked to delete ${NAME}. 1 of 3 Admins have approved.`)).toBeInTheDocument();
    // The row now says it is pending, who asked, who has and has not answered, and when it lapses.
    const cell = (await screen.findByText("Pending")).closest("td")!;
    expect(cell.querySelector(".badge.soon")).not.toBeNull();
    expect(cell).toHaveTextContent(/Asked by person-000, .*\. 1 of 3 approved: person-000 \(you\)\. Not answered: person-001, person-002\. Expires in 7 days, on /);
    expect(cell).toHaveTextContent("Unarchive is off until it is answered, expires or is refused.");
    await settled("Request permanent delete", false);
    disabledOf("Unarchive").toBe(true);
    disabledOf("Cancel request").toBe(false);
  });

  it("approves at once, with no question, when it is not the last approval", async () => {
    const s = await fakeOpen(3, 2, asked());
    await settled("Approve", true);
    fireEvent.click(item(NAME, "Approve"));
    await waitFor(() => expect(s.calls).toContain("POST /archived-channels/2/delete-request/approve"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(`You approved deleting ${NAME}. 2 of 3 Admins have approved.`)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("Pending").closest("td")).toHaveTextContent("2 of 3 approved: person-000, person-001 (you). Not answered: person-002."));
    disabledOf("Approve").toBe(true);
    expect(item(NAME, "Approve").closest(".tip")).toHaveAccessibleDescription("You already answered.");
  });

  it("asks before the last approval, names who asked and who approved, and deletes at once when confirmed", async () => {
    const s = await fakeOpen(3, 3, asked({ approved: [{ id: 1, name: "person-000" }, { id: 2, name: "person-001" }], pending: [{ id: 3, name: "person-002" }] }));
    await settled("Approve", true);
    fireEvent.click(item(NAME, "Approve"));
    expect(dialog().getByRole("heading", { name: `Approve deleting ${NAME}?` })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveTextContent("Your approval is the last one. person-000 asked, and person-001 approved. When you approve, the channel is deleted at once.");
    expect(dialog().getByText(/All 3 Admins, now and again/)).toBeInTheDocument();
    expect(s.calls).not.toContain("POST /archived-channels/2/delete-request/approve");
    fireEvent.click(dialog().getByRole("button", { name: "Approve and delete" }));
    expect(await screen.findByText("No archived channels.")).toBeInTheDocument();
    expect(screen.getByText(`${NAME} was permanently deleted.`)).toBeInTheDocument();
  });

  it("says a last approval of only the asker's own, and an approval that did not delete", async () => {
    // Two Admins: the asker is the only one who approved, so the question names only them.
    await fakeOpen(2, 2, asked({ adminsAtStart: 2, pending: [{ id: 2, name: "person-001" }] }));
    await settled("Approve", true);
    fireEvent.click(item(NAME, "Approve"));
    expect(screen.getByRole("dialog")).toHaveTextContent("person-000 asked. When you approve");
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refuses at once with no question, and the row says Refused with who, and nothing was deleted", async () => {
    const s = await fakeOpen(3, 2, asked());
    await settled("Refuse", true);
    fireEvent.click(item(NAME, "Refuse"));
    await waitFor(() => expect(s.calls).toContain("POST /archived-channels/2/delete-request/refuse"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText(`You refused. The request to delete ${NAME} ended and nothing was deleted.`)).toBeInTheDocument();
    const cell = (await screen.findByText("Refused")).closest("td")!;
    expect(cell.querySelector(".badge.bad")).not.toBeNull();
    expect(cell).toHaveTextContent(/Refused by person-001, .*\. Asked by person-000, .*\. Nothing was deleted\./);
    // A refused request is replaced by a new one: asking is on again, and Unarchive too.
    await settled("Request permanent delete", true);
    disabledOf("Unarchive").toBe(false);
  });

  it("takes a request back for the Admin who asked, and the row has no request after", async () => {
    const s = await fakeOpen(3, 1, asked());
    await settled("Cancel request", true);
    fireEvent.click(item(NAME, "Cancel request"));
    await waitFor(() => expect(s.calls).toContain("POST /archived-channels/2/delete-request/cancel"));
    expect(await screen.findByText(`You took back the request to delete ${NAME}.`)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Pending")).toBeNull());
    await settled("Request permanent delete", true);
  });

  it("shows an expired request on its row until a new one replaces it", async () => {
    await fakeOpen(3, 1, asked({ state: "expired", endedAt: Date.now() - DAY, pending: [], approved: [{ id: 1, name: "person-000" }] }));
    const cell = (await screen.findByText("Expired")).closest("td")!;
    expect(cell.querySelector(".badge.off")).not.toBeNull();
    expect(cell).toHaveTextContent(/Lapsed .*\. Asked by person-000, .*, with no answer in 7 days\. Nothing was deleted\./);
    await settled("Request permanent delete", true);
  });

  it("counts the last day of a request in the singular and never less than one", async () => {
    await fakeOpen(3, 1, asked({ expiresAt: Date.now() + 1000 }));
    expect((await screen.findByText("Pending")).closest("td")).toHaveTextContent("Expires in 1 day, on ");
  });

  it("shows a refusal of the server in the question, as the server words it, and reads the list again when the row has changed", async () => {
    const s = await fakeOpen(3, 1);
    await settled("Request permanent delete", true);
    fireEvent.click(item(NAME, "Request permanent delete"));
    s.groupError = { status: 409, error: "A request to delete this channel is already open" };
    const before = s.calls.filter((c) => c.startsWith("GET /archived-channels")).length;
    fireEvent.click(dialog().getByRole("button", { name: "Request permanent delete" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("A request to delete this channel is already open");
    expect(dialog().getByRole("button", { name: "Request permanent delete" })).toHaveAccessibleDescription(/already open/);
    await waitFor(() => expect(s.calls.filter((c) => c.startsWith("GET /archived-channels")).length).toBeGreaterThan(before));
    s.groupError = { status: 500, error: "x" };
    fireEvent.click(dialog().getByRole("button", { name: "Request permanent delete" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(`Could not delete ${NAME} (HTTP 500). Nothing was changed.`));
    fireEvent.click(dialog().getByRole("button", { name: "Cancel" }));
    expect(s.archived).toHaveLength(1);
  });

  it("says a failed last approval as an approval, not a delete", async () => {
    const s = await fakeOpen(2, 2, asked({ adminsAtStart: 2, pending: [{ id: 2, name: "person-001" }] }));
    await settled("Approve", true);
    fireEvent.click(item(NAME, "Approve"));
    s.groupError = { status: 500, error: "x" };
    fireEvent.click(dialog().getByRole("button", { name: "Approve and delete" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(`Could not approve ${NAME} (HTTP 500). Nothing was changed.`));
  });

  it("shows a refusal of a step with no question above the list, never as a notice, and reads the list again", async () => {
    const s = await fakeOpen(3, 2, asked());
    await settled("Refuse", true);
    s.groupError = { status: 409, error: "That Admin has already answered this request" };
    fireEvent.click(item(NAME, "Refuse"));
    expect(await screen.findByRole("alert")).toHaveTextContent("That Admin has already answered this request");
    s.groupError = { status: 500, error: "x" };
    fireEvent.click(item(NAME, "Refuse"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Could not do that (HTTP 500). Nothing was changed."));
    fireEvent.click(item(NAME, "Cancel request").closest("tr")!.querySelector("button")!);
    expect(screen.queryByTestId("group-notice")).toBeNull();
  });

  it("locks Admin when a step answers 401", async () => {
    const s = await fakeOpen(3, 2, asked());
    await settled("Refuse", true);
    s.unlocked = false;
    fireEvent.click(item(NAME, "Refuse"));
    await waitFor(() => expect(screen.queryByRole("table", { name: "Archived channels" })).toBeNull());
  });

  it("keeps search, sort and paging working with the request's state in the name cell", async () => {
    const s = fakeServer({ unlocked: true, people: 3 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    admins(3, 1)(s);
    s.archived = [row(2, "bravo", { request: asked() }), row(3, "alpha"), ...Array.from({ length: 26 }, (_, i) => row(i + 4, `ch-${String(i).padStart(2, "0")}`))];
    render(<AdminView />);
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Admin sections" })).getByRole("button", { name: /^Archived channels/ }));
    await table();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search channels" }), { target: { value: "bravo" } });
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))).toEqual(["bravo"]), { timeout: 2000 });
    expect(await screen.findByText("Pending")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search channels" }), { target: { value: "" } });
    await waitFor(() => expect(screen.getByText("Showing 1 to 25 of 28")).toBeInTheDocument(), { timeout: 2000 });
    fireEvent.click(screen.getByRole("button", { name: "Group" }));
    await waitFor(() => expect(names(screen.getByRole("table", { name: "Archived channels" }))[0]).toBe("alpha"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(screen.getByText("Showing 26 to 28 of 28")).toBeInTheDocument());
  });

  it("says a request that lapsed before the click changed nothing, for a plain step and for the last approval", async () => {
    const lapse = `The request to delete ${NAME} had lapsed after 7 days, so your answer changed nothing. An Admin can ask again.`;
    const s = await fakeOpen(3, 2, asked());
    s.lapsed = true;
    await settled("Refuse", true);
    fireEvent.click(item(NAME, "Refuse"));
    expect(await screen.findByText(lapse)).toBeInTheDocument();
    expect(screen.queryByText(/You refused/)).toBeNull();
    cleanup();
    // The last approval is asked first, and the dialog's own answer says the same.
    const t = await fakeOpen(3, 3, asked({ approved: [{ id: 1, name: "person-000" }, { id: 2, name: "person-001" }], pending: [{ id: 3, name: "person-002" }] }));
    t.lapsed = true;
    await settled("Approve", true);
    fireEvent.click(item(NAME, "Approve"));
    fireEvent.click(dialog().getByRole("button", { name: "Approve and delete" }));
    expect(await screen.findByText(lapse)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(/was permanently deleted/)).toBeNull();
  });

  it("tells an Admin made after the request that they were not asked, not that they already answered", async () => {
    await fakeOpen(3, 3, asked({ approved: [{ id: 1, name: "person-000" }], pending: [{ id: 2, name: "person-001" }] }));
    await settled("Request permanent delete", false);
    disabledOf("Approve").toBe(true);
    disabledOf("Refuse").toBe(true);
    expect(item(NAME, "Approve").closest(".tip")).toHaveAccessibleDescription("You were not asked: you became an Admin after the request was made.");
    expect(item(NAME, "Refuse").closest(".tip")).toHaveAccessibleDescription("You were not asked: you became an Admin after the request was made.");
  });

  it("is off, and says why, while the Admins are not counted", async () => {
    const s = fakeServer({ unlocked: true, people: 3 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    admins(3, 1)(s);
    s.groupsFail = true;
    s.archived = [row(2, "crew")];
    render(<AdminView />);
    fireEvent.click(within(await screen.findByRole("navigation", { name: "Admin sections" })).getByRole("button", { name: /^Archived channels/ }));
    await table();
    expect(await screen.findByText(/Could not count the Admins/)).toBeInTheDocument();
    expect(item(NAME, "Request permanent delete")).toBeDisabled();
    expect(item(NAME, "Request permanent delete").closest(".tip")).toHaveAccessibleDescription("Counting the Admins.");
  });
});
