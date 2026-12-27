// A person in several groups (#1390, mockup/podium-several-groups.html): Admin > People and Admin > Groups, the lists their count
// buttons open, Create user's picks, and the cases Administrators adds.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminView } from "./AdminView";
import { fakeServer } from "./fakeAdmin";
import { deleteWords, fitRow, groupsWord } from "./groupWords";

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
const lastCall = (s: Server) => s.calls[s.calls.length - 1];

/** Admin opened on a server with Administrators (1), Frontend (2), Backend (3), and people: 1 in two, 2 an Administrator, 3 revoked. */
async function open(tweak: (s: Server) => void = () => {}, people = 4) {
  const s = fakeServer({ unlocked: true, people });
  s.groups.push({ id: 1, name: "Administrators", builtIn: true }, { id: 2, name: "Frontend" }, { id: 3, name: "Backend" });
  if (people >= 4) {
    s.people[0]!.groupIds = [2, 3];
    s.people[1]!.groupIds = [1, 2];
    s.people[2]!.revokedAt = 5;
    s.people[2]!.groupIds = [2];
    s.people[0]!.machines = [
      { name: "studio (9c1e)", lastSeenAt: 2_000 },
      { name: "laptop (5d20)", lastSeenAt: 9_000 },
    ];
  }
  tweak(s);
  render(<AdminView />);
  await screen.findByRole("navigation", { name: "Admin sections" });
  if (people) await screen.findByText("person-000");
  return s;
}
const nav = () => within(screen.getByRole("navigation", { name: "Admin sections" }));
async function openGroups() {
  fireEvent.click(nav().getByRole("button", { name: /^Groups/ }));
  await screen.findByRole("table", { name: "Groups" });
}
const click = (name: string | RegExp, scope: { getByRole: typeof screen.getByRole } = screen) => fireEvent.click(scope.getByRole("button", { name }));
const dialog = () => within(screen.getByRole("dialog"));
const rowNames = (table: HTMLElement) => within(table).getAllByRole("row").slice(1).map((r) => r.querySelector(".who, .sg-name")!.textContent);

/** Types in a search-to-pick and waits for its list. */
async function search(label: string, text = "") {
  const input = screen.getByRole("combobox", { name: label });
  fireEvent.click(input);
  if (text) fireEvent.change(input, { target: { value: text } });
  await waitFor(() => expect(screen.getByRole("listbox", { hidden: false })).toBeInTheDocument());
  return input;
}
async function pick(label: string, option: RegExp, text = "") {
  const input = await search(label, text);
  fireEvent.click(await screen.findByRole("option", { name: option }));
  return input;
}

describe("the words and the chip fit", () => {
  it("says what deleting a group does", () => {
    const log = "The archive is one entry in the Admin log.";
    expect(deleteWords(0, 0)).toEqual({ words: "No one is in it.", after: "" });
    expect(deleteWords(1, 0)).toEqual({ words: "Deleting it archives it. Its 1 person stays in it.", after: `While it is archived it gives them no access to its projects. ${log}` });
    expect(deleteWords(3, 0).words).toBe("Deleting it archives it. Its 3 people stay in it.");
    expect(deleteWords(1, 1, false).after).toBe(`While it is archived it gives them no access to its projects, and they are in no group. It has no channel, and it can still be unarchived from Archived channels. ${log}`);
    expect(deleteWords(3, 3).after).toBe(`While it is archived it gives them no access to its projects, and all of them are in no group. ${log}`);
    expect(deleteWords(3, 1).after).toBe(`While it is archived it gives them no access to its projects, and 1 of them is in no group. ${log}`);
    expect(deleteWords(4, 2).after).toContain("and 2 of them are in no group");
    expect([groupsWord(0), groupsWord(1), groupsWord(2)]).toEqual(["No group", "1 group", "2 groups"]);
  });

  it("fits as many whole chips as the row holds and counts the rest", () => {
    expect(fitRow([100, 100], 300, 60)).toEqual({ chips: 2, more: null });
    expect(fitRow([100, 100, 100], 0, 60)).toEqual({ chips: 3, more: null });
    expect(fitRow([100, 100, 100], 280, 60)).toEqual({ chips: 2, more: "+1 more" });
    expect(fitRow([100, 100, 100], 170, 60)).toEqual({ chips: 1, more: "+2 more" });
    // The first fits alone but not beside the button.
    expect(fitRow([100, 100, 100], 130, 60)).toEqual({ chips: 0, more: "3 groups" });
    // A name too long for the row itself is the only one cut.
    expect(fitRow([200, 100], 130, 60)).toEqual({ chips: 1, more: "+1 more" });
    expect(fitRow([200], 130, 60)).toEqual({ chips: 1, more: null });
  });
});

describe("Admin > People", () => {
  it("leads with who reports here, and with the token and the certificate each one has (#1759)", async () => {
    await open();
    expect(screen.getByText("Who reports to this server, with a token for the console and a certificate for the reporter.")).toHaveClass("lead");
  });

  it("shows a count button for groups and machines, and no group names or select", async () => {
    await open();
    expect(screen.getByRole("button", { name: "2 groups: groups of person-000" })).toHaveTextContent("2 groups");
    expect(screen.getByRole("button", { name: "No group: groups of person-003" })).toHaveTextContent("No group");
    expect(screen.getByRole("button", { name: "2 machines seen for person-000" })).toHaveTextContent("2 machines");
    expect(within(screen.getByText("person-003").closest("tr")!).getByText("none yet")).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "People" });
    expect(table).toHaveClass("sg-fixed");
    expect(table.querySelectorAll("col")).toHaveLength(8);
    expect(within(table).queryByRole("combobox")).toBeNull();
    expect(table).not.toHaveTextContent("Frontend");
  });

  it("sorts the whole list on the server from a heading, from page one", async () => {
    const s = await open();
    const head = () => screen.getByRole("columnheader", { name: /^Groups/ });
    expect(screen.getByRole("columnheader", { name: /^Person/ })).toHaveAttribute("aria-sort", "ascending");
    const first = () => rowNames(screen.getByRole("table", { name: "People" }))[0];
    click(/^Groups/, within(head()));
    await waitFor(() => expect(first()).toBe("person-003"));
    expect(head()).toHaveAttribute("aria-sort", "ascending");
    expect(lastCall(s)).toContain("page=1&pageSize=50&sort=groups&dir=asc");
    click(/^Groups/, within(head()));
    await waitFor(() => expect(first()).toBe("person-000"));
    expect(head()).toHaveAttribute("aria-sort", "descending");
    expect(lastCall(s)).toContain("sort=groups&dir=desc");
  });

  it("lists a person's groups, adds one by search and removes one, with the count behind following", async () => {
    const s = await open();
    const opener = screen.getByRole("button", { name: "2 groups: groups of person-000" });
    opener.focus();
    fireEvent.click(opener);
    const table = await screen.findByRole("table", { name: "Groups of person-000" });
    expect(rowNames(table)).toEqual(["Backend", "Frontend"]);
    expect(dialog().getByText("In 2 groups")).toBeInTheDocument();
    expect(dialog().getByText("Each change is saved as you make it.")).toBeInTheDocument();
    expect(dialog().getByRole("button", { name: "Close (Esc)" })).toBeInTheDocument();

    const input = await search("Add a group");
    expect(await screen.findByRole("option", { name: /Frontend.*Already in it/ })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("option", { name: /Administrators/ })).toHaveTextContent("Can open Admin with their own token");
    // A greyed entry is not picked.
    fireEvent.click(screen.getByRole("option", { name: /Frontend/ }));
    expect(s.calls.filter((c) => c.startsWith("PUT"))).toEqual([]);
    // Escape closes the list and leaves the dialog.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".ch-ac [role=option]")).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    click("Remove person-000 from Backend", dialog());
    expect(await dialog().findByText("Removed Backend. It is in the Admin log.")).toBeInTheDocument();
    expect(s.calls).toContain("DELETE /people/1/groups/3");
    await waitFor(() => expect(input).toHaveFocus());
    await pick("Add a group", /Backend/);
    expect(await dialog().findByText("Added Backend. It is in the Admin log.")).toBeInTheDocument();
    expect(s.people[0]!.groupIds).toEqual([2, 3]);

    click("Done", dialog());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(opener).toHaveFocus();
  });

  it("searches, sorts and pages a person's groups, and says when none matches", async () => {
    const s = await open((s) => {
      for (let i = 0; i < 60; i++) s.groups.push({ id: 10 + i, name: `Team ${String(i).padStart(2, "0")}` });
      s.people[0]!.groupIds = s.groups.slice(1).map((g) => g.id);
    });
    click("62 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    expect(dialog().getByText("Showing 1 to 50 of 62")).toBeInTheDocument();
    click("Next", dialog());
    expect(await dialog().findByText("Showing 51 to 62 of 62")).toBeInTheDocument();
    fireEvent.change(dialog().getByLabelText("Rows per page"), { target: { value: "100" } });
    expect(await dialog().findByText("Showing 1 to 62 of 62")).toBeInTheDocument();
    click("People", dialog());
    await waitFor(() => expect(lastCall(s)).toContain("sort=count&dir=asc"));
    fireEvent.change(dialog().getByLabelText("Search existing groups"), { target: { value: "zzz" } });
    expect(await dialog().findByText("None of their groups matches “zzz”. Clear the search to see them all.")).toBeInTheDocument();
  });

  it("goes back a page when the last row of the last page is removed", async () => {
    await open((s) => {
      for (let i = 0; i < 49; i++) s.groups.push({ id: 10 + i, name: `Team ${String(i).padStart(2, "0")}` });
      s.people[0]!.groupIds = s.groups.slice(1).map((g) => g.id);
    });
    click("51 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    click("Next", dialog());
    expect(await dialog().findByText("Showing 51 to 51 of 51")).toBeInTheDocument();
    fireEvent.click(dialog().getByRole("button", { name: /^Remove person-000 from/ }));
    expect(await dialog().findByText("Showing 1 to 50 of 50")).toBeInTheDocument();
  });

  it("says why nothing can be added: no group yet, every group, or a revoked token", async () => {
    await open((s) => {
      s.people[3]!.groupIds = [];
      s.people[0]!.groupIds = [1, 2, 3];
    });
    click("No group: groups of person-003");
    expect(await screen.findByText("No group yet. Search above to add one.")).toBeInTheDocument();
    expect(dialog().getByText("In no group")).toBeInTheDocument();
    expect(dialog().queryByLabelText("Search existing groups")).toBeNull();
    click("Done", dialog());
    click("3 groups: groups of person-000");
    expect(await screen.findByText("They are in every group. Create another on the Groups page.")).toBeInTheDocument();
    expect(dialog().getByRole("combobox", { name: "Add a group" })).toBeDisabled();
    click("Done", dialog());
    click("1 group: groups of person-002");
    expect(await screen.findByText("Their token is revoked. Issue a new token to change their groups.")).toBeInTheDocument();
    await screen.findByRole("table", { name: "Groups of person-002" });
    expect(dialog().queryByRole("button", { name: /^Remove/ })).toBeNull();
    expect(dialog().queryByText("Each change is saved as you make it.")).toBeNull();
  });

  it("asks before adding to Administrators, and Escape or Cancel changes nothing", async () => {
    const s = await open();
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    const input = await pick("Add a group", /Administrators/);
    expect(await screen.findByText("Add person-000 to Administrators?")).toBeInTheDocument();
    expect(dialog().getByRole("button", { name: "Add to Administrators" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Add person-000 to Administrators?")).toBeNull();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(input).toHaveFocus();
    await pick("Add a group", /Administrators/);
    click("Cancel", dialog());
    expect(s.calls.filter((c) => c.startsWith("PUT"))).toEqual([]);
    await pick("Add a group", /Administrators/);
    click("Add to Administrators", dialog());
    expect(await dialog().findByText("Added Administrators. It is in the Admin log.")).toBeInTheDocument();
    expect(s.people[0]!.groupIds).toContain(1);
    // Escape again closes the dialog.
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks before removing from Administrators, naming what they stay in, and shows the server's refusal", async () => {
    const s = await open();
    click("2 groups: groups of person-001");
    await screen.findByRole("table", { name: "Groups of person-001" });
    click("Remove person-001 from Administrators", dialog());
    expect(screen.getByText("Remove person-001 from Administrators?")).toBeInTheDocument();
    expect(screen.getByText(/Their open Admin session locks\. They stay in their other group, Frontend\./)).toBeInTheDocument();
    click("Remove from Administrators", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("person-001 is the last person in Administrators who can sign in. Add another person to it first.");
    expect(s.people[1]!.groupIds).toEqual([1, 2]);
  });

  it.each([
    [[1], "You are then in no group."],
    [[1, 2], "You stay in your other group, Frontend."],
    [[1, 2, 3], "You stay in your other 2 groups."],
  ])("asks yourself, and goes to the sign-in when you take yourself out (%j)", async (groupIds, rest) => {
    await open((s) => {
      s.me = 2;
      s.people[1]!.groupIds = groupIds;
      s.people[3]!.groupIds = [1];
    });
    click(/groups?: groups of person-001/);
    await screen.findByRole("table", { name: "Groups of person-001" });
    click("Remove person-001 from Administrators", dialog());
    await screen.findByText("Remove yourself from Administrators?");
    expect(screen.getByText(new RegExp(`this Admin session locks as soon as you confirm.*${rest}`))).toBeInTheDocument();
    click("Remove from Administrators", dialog());
    expect(await screen.findByText("You are no longer in Administrators, so Admin is locked.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Token")).toBeInTheDocument();
  });

  it("keeps saying why Admin locked when a second change is refused after you take yourself out (#1389)", async () => {
    await open((s) => {
      s.me = 2;
      s.people[1]!.groupIds = [1, 2];
      s.people[3]!.groupIds = [1];
    });
    click("2 groups: groups of person-001");
    await screen.findByRole("table", { name: "Groups of person-001" });
    // The first change is answered late, and by then the session is over.
    const served = window.fetch;
    let refuse = () => {};
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== "DELETE" || !String(input).endsWith("/groups/2")) return served(input, init);
      return new Promise<Response>((resolve) => {
        refuse = () => resolve(new Response(JSON.stringify({ ok: false, error: "locked" }), { status: 401 }));
      });
    });
    click("Remove person-001 from Frontend", dialog());
    click("Remove person-001 from Administrators", dialog());
    await screen.findByText("Remove yourself from Administrators?");
    click("Remove from Administrators", dialog());
    expect(await screen.findByText("You are no longer in Administrators, so Admin is locked.")).toBeInTheDocument();
    await act(async () => refuse());
    expect(screen.getByText("You are no longer in Administrators, so Admin is locked.")).toBeInTheDocument();
    expect(screen.queryByText(/Admin locked after/)).toBeNull();
  });

  it("says what failed when a change fails, locks on a 401, and says when a list does not load", async () => {
    const s = await open();
    s.membershipError = { status: 500, error: "failed" };
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    click("Remove person-000 from Backend", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("Could not remove person-000 from Backend (HTTP 500). Nothing was changed.");
    await pick("Add a group", /Administrators/);
    click("Add to Administrators", dialog());
    expect(await dialog().findByText("Could not add person-000 to Administrators (HTTP 500). Nothing was changed.")).toBeInTheDocument();
    // A request that never got an answer is not said to have changed nothing.
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => (init?.method === "DELETE" ? Promise.reject(new Error("offline")) : answering(input, init)));
    click("Remove person-000 from Backend", dialog());
    expect(await dialog().findByText("Could not remove person-000 from Backend (offline).")).toBeInTheDocument();
    vi.stubGlobal("fetch", answering);
    click("Done", dialog());
    s.listsFail = true;
    click("2 groups: groups of person-000");
    expect(await screen.findByText("Could not load their groups (HTTP 500). Close this and open it again.")).toBeInTheDocument();
    click("Done", dialog());
    click("2 machines seen for person-000");
    expect(await screen.findByText("Could not load their machines (HTTP 500). Close this and open it again.")).toBeInTheDocument();
    click("Done", dialog());
    s.listsFail = false;
    s.membershipError = { status: 401, error: "locked" };
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    s.expire = true;
    click("Remove person-000 from Backend", dialog());
    expect(await screen.findByLabelText("Token")).toBeInTheDocument();
  });

  it("lists the machines with when each was last seen, claiming only what the server keeps", async () => {
    const s = await open();
    click("2 machines seen for person-000");
    const table = await screen.findByRole("table", { name: "Machines seen for person-000" });
    expect(rowNames(table)).toEqual(["laptop (5d20)", "studio (9c1e)"]);
    expect(dialog().getByText("2 machines, at most 10 kept")).toBeInTheDocument();
    expect(dialog().getByText("A machine unseen for 30 days is dropped at their next report.")).toBeInTheDocument();
    click("Last seen", dialog());
    await waitFor(() => expect(rowNames(table)).toEqual(["studio (9c1e)", "laptop (5d20)"]));
    expect(lastCall(s)).toContain("sort=seen");
    fireEvent.change(dialog().getByLabelText("Search their machines"), { target: { value: "zzz" } });
    expect(await dialog().findByText("No machine matches “zzz”. Clear the search to see them all.")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Create user with groups", () => {
  const form = () => screen.getByRole("button", { name: "Create user" }).closest("form")!;
  const chips = () => [...form().querySelectorAll(".sg-chipname")].map((c) => c.textContent);

  it("picks groups by search and creates the person in them", async () => {
    const s = await open();
    const input = await pick("Groups (optional)", /Frontend/);
    await pick("Groups (optional)", /Backend/);
    expect(chips()).toEqual(["Frontend", "Backend"]);
    expect(input).toHaveFocus();
    fireEvent.click(input);
    expect(await screen.findByRole("option", { name: /Frontend/ })).toHaveTextContent("Already chosen");
    fireEvent.blur(input);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dana" } });
    click("Create user");
    await screen.findByText(/^pdm_/);
    expect(s.createBodies).toEqual([{ name: "Dana", groupIds: [2, 3] }]);
    expect(chips()).toEqual([]);
    expect(screen.getByLabelText("Name")).toHaveValue("");
  });

  it("removes a chip, moves focus to the next and says what is left", async () => {
    await open();
    const input = await pick("Groups (optional)", /Frontend/);
    await pick("Groups (optional)", /Backend/);
    click("Remove Frontend");
    expect(screen.getByText("Removed Frontend. 1 group chosen.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Remove Backend" })).toHaveFocus());
    click("Remove Backend");
    expect(screen.getByText("Removed Backend. No group chosen.")).toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it("asks before creating an Administrator, and says what went wrong", async () => {
    const s = await open();
    click("Create user");
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a name.");
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await pick("Groups (optional)", /Administrators/);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dana" } });
    click("Create user");
    expect(screen.getByText("Create Dana as an Administrator?")).toBeInTheDocument();
    click("Cancel");
    expect(s.createBodies).toEqual([]);
    click("Create user");
    s.createError = { status: 409, error: "That name is already taken" };
    click("Create Administrator");
    expect(await screen.findByRole("alert")).toHaveTextContent("That name is already taken");
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    click("Create user");
    fireEvent.keyDown(screen.getByRole("button", { name: "Create Administrator" }), { key: "Escape" });
    expect(screen.queryByText("Create Dana as an Administrator?")).toBeNull();
    s.createError = null;
    click("Create user");
    click("Create Administrator");
    await screen.findByText(/^pdm_/);
  });

  it("works the list from the keyboard", async () => {
    await open();
    const input = screen.getByRole("combobox", { name: "Groups (optional)" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await screen.findByRole("option", { name: /Administrators/ });
    expect(screen.getByText("Showing 3 of 3 groups.")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveAttribute("aria-activedescendant", "new-g-o2");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chips()).toEqual(["Frontend"]);
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(await screen.findByText("No group matches “zzz”.")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    // Enter with the list closed does not submit the form.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("alert")).toBeNull();
    // Escape closes the list. A press on the list keeps the input's focus.
    fireEvent.click(input);
    await screen.findByText("No group matches “zzz”.");
    expect(fireEvent.mouseDown(screen.getByRole("listbox"))).toBe(false);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("No group matches “zzz”.")).toBeNull();
  });

  it("does not pick from the last search with Enter while the new one is still on its way", async () => {
    await open();
    const input = await search("Groups (optional)");
    await screen.findByRole("option", { name: /Administrators/ });
    fireEvent.change(input, { target: { value: "Back" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chips()).toEqual([]);
    await waitFor(() => expect(screen.queryByRole("option", { name: /Administrators/ })).toBeNull());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(chips()).toEqual(["Backend"]);
  });

  it("closes the Administrator question when the name changes, leaving the focus in the field", async () => {
    await open();
    await pick("Groups (optional)", /Administrators/);
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Dana" } });
    click("Create user");
    name.focus();
    fireEvent.change(name, { target: { value: "Dana K" } });
    expect(name).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Create Administrator" })).toBeNull();
  });

  it("does not mark the name wrong when a picked group has since been deleted", async () => {
    const s = await open();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dana" } });
    s.createError = { status: 404, error: "That group does not exist" };
    click("Create user");
    expect(await screen.findByRole("alert")).toHaveTextContent("That group does not exist");
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
  });

  it("does not claim a log entry for a change that had already been made", async () => {
    const s = await open();
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    s.people[0]!.groupIds = [2];
    click("Remove person-000 from Backend", dialog());
    await waitFor(() => expect(dialog().queryByRole("button", { name: "Remove person-000 from Backend" })).toBeNull());
    expect(dialog().queryByText(/It is in the Admin log/)).toBeNull();
  });

  it("locks Admin when creating is answered with a 401", async () => {
    const s = await open();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Dana" } });
    s.expire = true;
    click("Create user");
    expect(await screen.findByLabelText("Token")).toBeInTheDocument();
  });

  it("says when the search fails", async () => {
    await open();
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes("/groups/pick") ? Promise.resolve(new Response(JSON.stringify({ error: "failed" }), { status: 500 })) : answering(input, init)));
    fireEvent.click(screen.getByRole("combobox", { name: "Groups (optional)" }));
    const said = await screen.findByRole("alert");
    expect(said).toHaveTextContent("Could not search (failed). Type again to retry.");
    expect(said).toHaveClass("err");
    expect(said.closest("[role=listbox]")).toBeNull();
    // A press on the box keeps the input's focus, as one on the list does.
    expect(fireEvent.mouseDown(said)).toBe(false);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Groups (optional)" }), { key: "Escape" });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("scrolls the option the arrow keys reach into view", async () => {
    const scrolled: [string, unknown][] = [];
    Element.prototype.scrollIntoView = function (this: Element, how?: boolean | ScrollIntoViewOptions) {
      scrolled.push([this.id, how]);
    };
    try {
      await open();
      const input = await search("Groups (optional)");
      await screen.findByRole("option", { name: /Administrators/ });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(scrolled[scrolled.length - 1]).toEqual(["new-g-o2", { block: "nearest" }]);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  /** jsdom lays nothing out, so the row is given a width: 200 for every chip, 60 for the button. */
  function layOut(room: () => number) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const width = this.matches(".sg-chips, .sg-create, .f") ? room() : this.matches(".sg-chip") ? 100 : this.matches(".sg-more") ? 60 : 0;
      const top = this.matches("button[type=submit]") ? 50 : 0;
      return { width, height: this.matches(".f") ? 40 : 0, top, bottom: this.matches(".f") ? 40 : 0, left: 0, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  }

  it("keeps one row of chips, counts the rest, and lists them all in a dialog", async () => {
    let room = 190;
    let resized = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          resized = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    await open();
    layOut(() => room);
    await pick("Groups (optional)", /Frontend/);
    await pick("Groups (optional)", /Backend/);
    await pick("Groups (optional)", /Administrators/);
    expect(chips()).toEqual(["Frontend"]);
    // The button dropped under the Groups field, so the row sits between the two.
    expect(form()).toHaveClass("sg-stacked");
    const more = screen.getByRole("button", { name: "+2 more: show all 3 picked groups" });
    room = 400;
    act(() => resized());
    expect(chips()).toEqual(["Frontend", "Backend", "Administrators"]);
    room = 190;
    act(() => resized());
    expect(chips()).toEqual(["Frontend"]);
    expect(more).not.toBeNull();

    click("+2 more: show all 3 picked groups");
    const table = screen.getByRole("table", { name: "Groups for the new person" });
    expect(dialog().getByText("3 groups picked")).toBeInTheDocument();
    expect(dialog().getByText("They are added when you create the user.")).toBeInTheDocument();
    expect(rowNames(table)).toEqual(["Administratorsbuilt in", "Backend", "Frontend"]);
    click("Group", dialog());
    expect(rowNames(table)).toEqual(["Frontend", "Backend", "Administratorsbuilt in"]);
    click("People", dialog());
    expect(dialog().getByRole("columnheader", { name: "People" })).toHaveAttribute("aria-sort", "ascending");
    fireEvent.change(dialog().getByLabelText("Search picked groups"), { target: { value: "zzz" } });
    expect(dialog().getByText("None of the picked groups matches “zzz”. Clear the search to see them all.")).toBeInTheDocument();
    fireEvent.change(dialog().getByLabelText("Search picked groups"), { target: { value: "" } });
    click("Group", dialog());
    click("Remove Backend", dialog());
    expect(dialog().getByText("Removed Backend.")).toBeInTheDocument();
    await waitFor(() => expect(dialog().getByRole("button", { name: "Remove Frontend" })).toHaveFocus());
    click("Remove Frontend", dialog());
    await waitFor(() => expect(dialog().getByRole("button", { name: "Remove Administrators" })).toHaveFocus());
    click("Remove Administrators", dialog());
    expect(dialog().getByText("No group picked. Close this and search to pick one.")).toBeInTheDocument();
    await waitFor(() => expect(dialog().getByRole("button", { name: "Done" })).toHaveFocus());
    click("Done", dialog());
    // No "+N more" to go back to, so the search field takes the focus.
    expect(screen.getByRole("combobox", { name: "Groups (optional)" })).toHaveFocus();
    expect(form()).not.toHaveClass("sg-stacked");
  });

  it("shows only a count button when not even one chip fits beside it, and returns focus to it", async () => {
    await open();
    layOut(() => 130);
    await pick("Groups (optional)", /Frontend/);
    await pick("Groups (optional)", /Backend/);
    expect(chips()).toEqual([]);
    const count = screen.getByRole("button", { name: "2 groups: show all 2 picked groups" });
    fireEvent.click(count);
    click("Done", dialog());
    expect(count).toHaveFocus();
  });

  it("gives a cut name its title", async () => {
    await open();
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    await pick("Groups (optional)", /Frontend/);
    expect(form().querySelector(".sg-chipname")).toHaveAttribute("title", "Frontend");
  });
});

describe("Admin > Groups", () => {
  it("counts each group's people on a button, sorts by name and count, and draws no admin secret chip", async () => {
    const s = await open();
    await openGroups();
    expect(screen.getByRole("button", { name: "3 people in Frontend" })).toHaveTextContent("3 people");
    expect(screen.getByRole("button", { name: "1 person in Administrators" })).toBeInTheDocument();
    expect(screen.queryByText("Admin (secret)")).toBeNull();
    expect(screen.queryByText("Built in. It cannot be renamed or deleted.", { selector: ".hint" })).toBeNull();
    expect(screen.getByText("A person in several groups is in each one's People count and listed under each on the wall. Their spend is counted once, in the group they have been in longest.")).toBeInTheDocument();
    expect(screen.getByText("A person can be in any number of groups. Groups arrange the console, and the built-in Administrators group also lets its people open Admin with their own token.")).toBeInTheDocument();
    expect(screen.getByText("Rename a group and its channel is renamed with it. Deleting a group archives it. Its people stay in it, and it gives them no access to its projects while it is archived.")).toBeInTheDocument();
    click("People", within(screen.getByRole("table", { name: "Groups" })));
    await waitFor(() => expect(lastCall(s)).toContain("sort=count&dir=asc"));
    await waitFor(() => expect(rowNames(screen.getByRole("table", { name: "Groups" }))).toEqual(["Administrators", "Backend", "Frontend"]));
  });

  it("greys Delete for Administrators and says why on focus", async () => {
    await open();
    await openGroups();
    const del = screen.getByRole("button", { name: "Delete the group Administrators" });
    expect(del).toHaveAttribute("aria-disabled", "true");
    expect(del).not.toBeDisabled();
    expect(del).toHaveAccessibleDescription("Administrators is built in. It cannot be renamed or deleted.");
    fireEvent.focus(del);
    expect(screen.getByText("Administrators is built in. It cannot be renamed or deleted.")).toBeVisible();
    fireEvent.click(del);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("A person in this group can open Admin with their own token. The admin secret also opens it.")).toBeInTheDocument();
  });

  it("lists a group's people, adds and removes them, and refuses nobody silently", async () => {
    const s = await open();
    await openGroups();
    click("3 people in Frontend");
    const table = await screen.findByRole("table", { name: "People in Frontend" });
    expect(rowNames(table)).toEqual(["person-000", "person-001", "person-002"]);
    expect(dialog().getByText("3 people")).toBeInTheDocument();
    expect(within(table).queryByRole("button", { name: "Remove person-002 from Frontend" })).toBeNull();
    expect(within(table).getByText("person-001").closest(".who")).toHaveClass("isadmin");
    const input = await search("Add a person");
    expect(await screen.findByRole("option", { name: /person-000/ })).toHaveTextContent("Already in it");
    expect(screen.getByRole("option", { name: /person-003/ })).toHaveTextContent("No group");
    fireEvent.keyDown(input, { key: "Escape" });
    await pick("Add a person", /person-003/);
    expect(await dialog().findByText("Added person-003. It is in the Admin log.")).toBeInTheDocument();
    click("Remove person-000 from Frontend", dialog());
    expect(await dialog().findByText("Removed person-000. It is in the Admin log.")).toBeInTheDocument();
    click("Token", dialog());
    await waitFor(() => expect(lastCall(s)).toContain("sort=token"));
    fireEvent.change(dialog().getByLabelText("Search people in this group"), { target: { value: "zzz" } });
    expect(await dialog().findByText("No one here matches “zzz”. Clear the search to see them all.")).toBeInTheDocument();
    click("Done", dialog());
    expect(await screen.findByRole("button", { name: "3 people in Frontend" })).toBeInTheDocument();
  });

  it("says in the Administrators dialog who can open Admin, and asks before changing it", async () => {
    const s = await open();
    await openGroups();
    click("1 person in Administrators");
    await screen.findByRole("table", { name: "People in Administrators" });
    expect(dialog().getByText("1 person here can open Admin with their own token. The admin secret also opens it.")).toBeInTheDocument();
    await pick("Add a person", /person-003/);
    expect(screen.getByText("Add person-003 to Administrators?")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByText("Add person-003 to Administrators?")).toBeNull();
    click("Remove person-001 from Administrators", dialog());
    expect(screen.getByText("Remove person-001 from Administrators?")).toBeInTheDocument();
    click("Remove from Administrators", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("last person in Administrators");
    expect(s.people[1]!.groupIds).toContain(1);
  });

  it("says when no one in Administrators can open Admin, and shows an empty group", async () => {
    await open((s) => {
      s.people[1]!.groupIds = [2];
    });
    await openGroups();
    click("No one in Administrators");
    expect(await screen.findByText("No one yet. Search above to add a person.")).toBeInTheDocument();
    expect(dialog().getByText("No one here can open Admin with their own token. The admin secret still opens it.")).toBeInTheDocument();
    expect(dialog().getByText("No one in it")).toBeInTheDocument();
    expect(dialog().queryByLabelText("Search people in this group")).toBeNull();
  });

  it("says when a group's people do not load", async () => {
    const s = await open();
    await openGroups();
    s.listsFail = true;
    click("3 people in Frontend");
    expect(await screen.findByText("Could not load its people (HTTP 500). Close this and open it again.")).toBeInTheDocument();
  });

  it("asks in a dialog before deleting, and returns focus when cancelled", async () => {
    const s = await open();
    await openGroups();
    const del = screen.getByRole("button", { name: "Delete the group Frontend" });
    del.focus();
    fireEvent.click(del);
    expect(screen.getByRole("dialog", { name: "Delete the group Frontend?" })).toBeInTheDocument();
    expect(await dialog().findByText("Deleting it archives it. Its 3 people stay in it.")).toBeInTheDocument();
    expect(dialog().getByText("While it is archived it gives them no access to its projects, and 1 of them is in no group. The archive is one entry in the Admin log.")).toBeInTheDocument();
    click("Cancel", dialog());
    expect(del).toHaveFocus();
    fireEvent.click(del);
    s.groupError = { status: 500, error: "failed" };
    await waitFor(() => expect(dialog().getByRole("button", { name: "Delete group" })).toBeEnabled());
    click("Delete group", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("Could not delete Frontend (HTTP 500). Nothing was changed.");
    s.groupError = { status: 400, error: "that group cannot go" };
    click("Delete group", dialog());
    expect(await dialog().findByText("that group cannot go")).toBeInTheDocument();
    s.groupError = null;
    click("Delete group", dialog());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("Name")).toHaveFocus();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Delete the group Frontend" })).toBeNull());
  });

  it("renames a group in a dialog, lowercases what is typed, shows each refusal's reason and returns focus", async () => {
    const s = await open();
    await openGroups();
    const rename = screen.getByRole("button", { name: "Rename the group Frontend" });
    rename.focus();
    fireEvent.click(rename);
    expect(screen.getByRole("dialog", { name: "Rename the group Frontend" })).toBeInTheDocument();
    const field = dialog().getByLabelText("New name");
    // The name field has the focus when the dialog opens, so a person can type at once (#1487).
    expect(field).toHaveFocus();
    expect(field).toHaveValue("Frontend");
    expect(dialog().getByText(/The old name is free at once\. Everyone in the group is told/)).toBeInTheDocument();
    // Unchanged or empty: nothing is sent.
    fireEvent.change(field, { target: { value: "" } });
    click("Rename group", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("Enter a group name.");
    fireEvent.change(field, { target: { value: "Frontend" } });
    click("Rename group", dialog());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rename).toHaveFocus();
    // Refusals say why, on the field.
    fireEvent.click(rename);
    fireEvent.change(dialog().getByLabelText("New name"), { target: { value: "Backend" } });
    click("Rename group", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("That group already exists");
    expect(dialog().getByLabelText("New name")).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(dialog().getByLabelText("New name"), { target: { value: "front end" } });
    click("Rename group", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("A group name is 1 to 40 lowercase letters");
    s.groupError = { status: 500, error: "failed" };
    click("Rename group", dialog());
    expect(await dialog().findByRole("alert")).toHaveTextContent("Could not rename Frontend (HTTP 500). Nothing was changed.");
    s.groupError = null;
    fireEvent.change(dialog().getByLabelText("New name"), { target: { value: "Web-Team" } });
    expect(dialog().getByLabelText("New name")).toHaveValue("web-team");
    click("Rename group", dialog());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("button", { name: "Rename the group web-team" })).toBeInTheDocument();
    expect(s.groups.map((g) => g.name)).toContain("web-team");
  });

  it("greys Rename for Administrators and says why, and locks on a 401 while renaming", async () => {
    const s = await open();
    await openGroups();
    const rename = screen.getByRole("button", { name: "Rename the group Administrators, not allowed" });
    expect(rename).toHaveAttribute("aria-disabled", "true");
    expect(rename).toHaveAccessibleDescription("Administrators is built in. It cannot be renamed.");
    fireEvent.click(rename);
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Rename the group Backend");
    fireEvent.change(dialog().getByLabelText("New name"), { target: { value: "ops" } });
    s.expire = true;
    click("Rename group", dialog());
    expect(await screen.findByLabelText("Token")).toBeInTheDocument();
  });

  it("says under each group's name what its channel is, and keeps a channel that is down to one person or none (#1487)", async () => {
    await open((s) => {
      s.groups.push({ id: 4, name: "Quiet", channel: true });
    });
    await openGroups();
    const line = (name: string) => within(screen.getByRole("table", { name: "Groups" })).getByText(name, { selector: ".who" }).closest(".gc-g")!.querySelector(".gc-ch2")!;
    // Two or more people: a channel of the same name, with a lock. One person and no channel yet: it starts at two.
    expect(line("Frontend")).toHaveTextContent("Private channel of the same name");
    expect(line("Frontend").querySelector("svg")).not.toBeNull();
    expect(line("Backend")).toHaveTextContent("No channel yet, it starts at two people");
    expect(line("Backend").querySelector("svg")).toBeNull();
    expect(line("Administrators")).toHaveTextContent("No channel yet, it starts at two people");
    // Kept once made, with no one in it.
    expect(line("Quiet")).toHaveTextContent("Private channel, no one in it");
  });

  it("says the built-in group's channel is always on once it has one", async () => {
    await open((s) => {
      s.groups[0]!.channel = true;
    });
    await openGroups();
    expect(screen.getByText("Channel always on, cannot be archived or renamed")).toBeInTheDocument();
  });

  it("says when the group to delete cannot be read, and locks on a 401", async () => {
    const s = await open();
    await openGroups();
    s.listsFail = true;
    click("Delete the group Backend");
    expect(await dialog().findByText("Could not load the group (HTTP 500). Close this and open it again.")).toBeInTheDocument();
    expect(dialog().queryByText("Loading…")).toBeNull();
    expect(dialog().getByRole("button", { name: "Delete group" })).toBeDisabled();
    click("Cancel", dialog());
    s.listsFail = false;
    s.groupError = { status: 401, error: "locked" };
    click("Delete the group Backend");
    await waitFor(() => expect(dialog().getByRole("button", { name: "Delete group" })).toBeEnabled());
    s.expire = true;
    click("Delete group", dialog());
    expect(await screen.findByLabelText("Token")).toBeInTheDocument();
  });

  it("creates a group and marks the name when it is taken", async () => {
    const s = await open();
    await openGroups();
    click("Create group");
    expect(screen.getByRole("alert")).toHaveTextContent("Enter a group name.");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Frontend" } });
    click("Create group");
    expect(await screen.findByText("That group already exists")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Design" } });
    click("Create group");
    expect(await screen.findByRole("button", { name: "No one in design" })).toBeInTheDocument();
    s.groupError = { status: 401, error: "locked" };
    s.expire = true;
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Ops" } });
    click("Create group");
    expect(await screen.findByLabelText("Token")).toBeInTheDocument();
  });
});

describe("the name of a group (#1504)", () => {
  const FORMAT = "A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.";

  it("shows the format beside the field and allows 40 characters", async () => {
    await open();
    await openGroups();
    const field = screen.getByLabelText("Name");
    expect(field).toHaveAttribute("maxlength", "40");
    expect(field).toHaveAccessibleDescription(/1 to 40 lowercase letters, digits or hyphens, starting with a letter or digit\. A capital is made lowercase\. A group and a public channel cannot have the same name, and general and group are reserved\./);
  });

  it("shows the reason the server gives for a name it refuses, and creates the name folded to lowercase", async () => {
    await open();
    await openGroups();
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Front End" } });
    click("Create group");
    expect(await screen.findByRole("alert")).toHaveTextContent(FORMAT);
    expect(name).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(name, { target: { value: "General" } });
    click("Create group");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent('"general" is reserved.'));
    fireEvent.change(name, { target: { value: "Dev-Ops" } });
    click("Create group");
    expect(await screen.findByRole("button", { name: "No one in dev-ops" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("finds the built-in group by its flag and not by its name, in the question before it changes", async () => {
    const s = await open((x) => {
      x.groups[0]!.name = "bosses";
    });
    click("2 groups: groups of person-001");
    await screen.findByRole("table", { name: "Groups of person-001" });
    click("Remove person-001 from bosses", dialog());
    expect(screen.getByText("Remove person-001 from Administrators?")).toBeInTheDocument();
    click("Cancel", dialog());
    expect(s.people[1]!.groupIds).toEqual([1, 2]);
  });

  it("tells every Admin which groups the upgrade renamed, with the ten first and the rest counted", async () => {
    await open((s) => {
      s.renames = Array.from({ length: 12 }, (_, i) => ({ seq: i + 1, t: 5, groupId: 100 + i, from: `Old Name ${i}`, to: `old-name-${i}` }));
    });
    await openGroups();
    await waitFor(() => expect(document.getElementById("admin-group-renames")).not.toBeNull());
    const box = document.getElementById("admin-group-renames");
    expect(box).toHaveTextContent("12 groups were renamed when Podium was upgraded, so every name follows the channel format. Each rename is in the Admin log.");
    expect(box).toHaveTextContent("Old Name 0 is now old-name-0.");
    expect(box).toHaveTextContent("Old Name 9 is now old-name-9.");
    expect(box).not.toHaveTextContent("Old Name 10");
    expect(box).toHaveTextContent("And 2 more.");
  });

  it("says nothing of renames when there were none", async () => {
    await open();
    await openGroups();
    expect(document.getElementById("admin-group-renames")).toBeNull();
  });
});

describe("loading and focus in the list dialogs", () => {
  /** Leaves every GET whose path matches unanswered, so what shows while loading can be read. */
  function holding(path: RegExp) {
    const answering = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => ((init?.method ?? "GET") === "GET" && path.test(String(input)) ? new Promise<Response>(() => {}) : answering(input, init)));
  }

  it("gives the scrolling list the standard focus ring", async () => {
    await open();
    click("2 groups: groups of person-000");
    expect(screen.getByRole("region", { name: "The list" })).toHaveClass("scroll");
  });

  it.each([
    [/\/people\/1\/groups/, "2 groups: groups of person-000"],
    [/\/people\/1\/machines/, "2 machines seen for person-000"],
  ])("says Loading… while a person's list is on its way (%s)", async (path, button) => {
    await open();
    holding(path);
    click(button);
    expect(dialog().getByText("Loading…")).toHaveClass("empty");
  });

  it.each(["3 people in Frontend", "Delete the group Frontend"])("says Loading… while a group is read (%s)", async (button) => {
    await open();
    await openGroups();
    holding(/\/groups\/2/);
    click(button);
    expect(dialog().getByText("Loading…")).toHaveClass("empty");
  });

  it("drops Loading… once the list is there or has failed", async () => {
    const s = await open();
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    expect(dialog().queryByText("Loading…")).toBeNull();
    click("Done", dialog());
    s.listsFail = true;
    click("2 groups: groups of person-000");
    await dialog().findByRole("alert");
    expect(dialog().queryByText("Loading…")).toBeNull();
  });

  it("focuses Done when adding the last group disables the add field", async () => {
    await open((s) => {
      s.people[0]!.groupIds = [1, 2];
    });
    click("2 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    await pick("Add a group", /Backend/);
    await waitFor(() => expect(dialog().getByRole("combobox", { name: "Add a group" })).toBeDisabled());
    await waitFor(() => expect(dialog().getByRole("button", { name: "Done" })).toHaveFocus());
  });

  it.each(["Remove from Administrators", "Cancel"])("focuses Done after the question when the add field is disabled (%s)", async (answer) => {
    await open((s) => {
      s.people[0]!.groupIds = [1, 2, 3];
    });
    click("3 groups: groups of person-000");
    await screen.findByRole("table", { name: "Groups of person-000" });
    await waitFor(() => expect(dialog().getByRole("combobox", { name: "Add a group" })).toBeDisabled());
    click("Remove person-000 from Administrators", dialog());
    click(answer, dialog());
    await waitFor(() => expect(dialog().getByRole("button", { name: "Done" })).toHaveFocus());
  });
});
