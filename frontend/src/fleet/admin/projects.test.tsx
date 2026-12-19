// Admin > Memory projects (#1396): the list and its Add a project form, and one project's repository names, groups, maintainers, rename and deletion, over a small in-memory server.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AdminError, type AdminApi } from "./adminApi";
import { ProjectsTab } from "./ProjectsTab";

afterEach(() => cleanup());

interface P {
  id: number;
  name: string;
  names: string[];
  groups: { id: number; name: string; people: number }[];
  maint: { id: number; name: string; admin: boolean; by: string | null }[];
  memories: number;
  requests?: number;
  flagged?: number;
  trashed?: number;
}

function server(projects: P[], opts: { memberCount?: number; viewerMember?: boolean; viewerId?: number | null } = {}) {
  const calls: string[] = [];
  const errors: Record<string, [number, string]> = {};
  const row = (p: P) => ({
    id: p.id, name: p.name, createdAt: 1, names: p.names, groupCount: p.groups.length, groupNames: p.groups.map((g) => g.name), memberCount: opts.memberCount ?? p.groups.reduce((n, g) => n + g.people, 0),
    maintainerCount: p.maint.length, maintainerNames: p.maint.map((m) => m.name), memories: p.memories, kept: p.memories - (p.trashed ?? 0), flagged: p.flagged ?? 0, trashed: p.trashed ?? 0, requests: p.requests ?? 0, viewerMember: opts.viewerMember ?? false,
  });
  const page = <T,>(rows: T[]) => ({ total: rows.length, page: 1, pageSize: 25, rows });
  const api = (async (method: string, path: string, body?: unknown) => {
    const url = path.split("?")[0]!;
    calls.push(`${method} ${url}${body ? ` ${JSON.stringify(body)}` : ""}`);
    const err = errors[`${method} ${url}`];
    if (err) throw new AdminError(err[0], err[1]);
    const m = /^\/brain\/projects\/(\d+)(?:\/(\w+))?(?:\/([^/]+))?$/.exec(url);
    const p = m ? projects.find((x) => x.id === Number(m[1])) : undefined;
    if (url === "/brain/projects" && method === "GET") return { ...page(projects.map(row)) };
    if (url === "/brain/projects" && method === "POST") {
      const b = body as { name: string };
      projects.push({ id: projects.length + 10, name: b.name, names: [b.name], groups: [], maint: [], memories: 0 });
      return { ok: true };
    }
    if (url === "/brain/projects/pick") return { total: projects.length, rows: projects.map((x) => ({ id: x.id, name: x.name })) };
    if (m && m[2] === "groups" && m[3] === "pick") return { total: 2, rows: [{ id: 5, name: "Crew", builtIn: false, memberCount: 3, has: false }, { id: 6, name: "Late", builtIn: false, memberCount: 1, has: true }] };
    if (!p) throw new AdminError(404, "unknown project");
    if (!m![2]) {
      if (method === "GET") return { ...row(p), repoNames: p.names.map((n) => ({ name: n, addedAt: 1 })) };
      if (method === "PUT") return (p.name = (body as { name: string }).name, { ok: true });
      projects.splice(projects.indexOf(p), 1);
      return { ok: true };
    }
    if (m![2] === "names") {
      if (method === "PUT") return (p.names.push((body as { name: string }).name), { ok: true, added: true });
      p.names = p.names.filter((n) => n !== decodeURIComponent(m![3]!));
      return { ok: true, removed: true };
    }
    if (m![2] === "groups") {
      if (method === "GET") {
        const q = /[?&]q=([^&]*)/.exec(path)?.[1];
        const rows = p.groups.filter((g) => !q || g.name.toLowerCase().includes(decodeURIComponent(q).toLowerCase()));
        return page(rows.map((g) => ({ ...g, assignedAt: 1, peopleNames: ["ann", "bo"].slice(0, g.people) })));
      }
      if (method === "PUT") return (p.groups.push({ id: Number(m![3]), name: "Crew", people: 3 }), { ok: true, changed: true });
      p.groups = p.groups.filter((g) => g.id !== Number(m![3]));
      return { ok: true, changed: true };
    }
    if (m![2] === "maintainers") {
      if (m![3] === "pick") return { total: 1, rows: [{ id: 7, name: "ann" }] };
      if (method === "GET") return { ...page(p.maint.map((x) => ({ id: x.id, name: x.name, appointed: !x.admin, admin: x.admin, appointedAt: 1, appointedBy: x.by, inGroups: p.groups.map((g) => g.name) }))), viewerId: opts.viewerId ?? null };
      if (method === "PUT") return (p.maint.push({ id: Number(m![3]), name: "ann", admin: false, by: "Root" }), { ok: true, changed: true });
      p.maint = p.maint.filter((x) => x.id !== Number(m![3]));
      return { ok: true, changed: true };
    }
    throw new Error(`unhandled ${method} ${url}`);
  }) as unknown as AdminApi;
  return { api, calls, errors, projects };
}

const shop = (over: Partial<P> = {}): P => ({ id: 1, name: "shop", names: ["shop", "shop-web"], groups: [{ id: 2, name: "Web", people: 2 }], maint: [{ id: 3, name: "dee", admin: true, by: null }], memories: 0, ...over });

function mount(s: ReturnType<typeof server>, props: { sort?: string; dir?: "asc" | "desc" } = {}) {
  const onLocked = vi.fn();
  const onPaging = vi.fn();
  const onCount = vi.fn();
  render(<ProjectsTab api={s.api} page={1} pageSize={50} sort={props.sort ?? "name"} dir={props.dir ?? "asc"} onPaging={onPaging} onCount={onCount} onLocked={onLocked} />);
  return { onLocked, onPaging, onCount };
}
const manage = async (name: string) => fireEvent.click(await screen.findByRole("button", { name: `Manage ${name}` }));

describe("the project list", () => {
  it("lists projects with their repository names and counts, and says what an empty list means", async () => {
    const s = server([shop({ requests: 3 })]);
    const { onCount } = mount(s);
    const table = await screen.findByRole("table", { name: "Memory projects" });
    expect(within(table).getByText("shop-web")).toBeInTheDocument();
    const cells = within(table).getAllByRole("cell").map((c) => c.textContent);
    // Project and its names, Groups, Maintainers, Memories, Requests, Actions (the mockup's order; no Members count column, #1681).
    // The groups and the maintainers are named, and the project's name is the button that opens it.
    expect(cells).toEqual(["shopshop, shop-web", "Web", "dee", "0", "3", "ManageMemories"]);
    expect(within(table).getByRole("button", { name: "shop" })).toBeInTheDocument();
    expect(screen.queryByText("You are a member")).toBeNull();
    await waitFor(() => expect(onCount).toHaveBeenCalledWith(1));
    cleanup();
    mount(server([]));
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
  });

  it("says a project with no group has no members, marks the Admin's own projects, and opens a project by its name", async () => {
    mount(server([shop({ groups: [], maint: [] })], { viewerMember: true }));
    const table = await screen.findByRole("table", { name: "Memory projects" });
    expect(within(table).getByText("None, so no members")).toBeInTheDocument();
    expect(within(table).getByText("You are a member")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "shop" }));
    expect(await screen.findByTestId("project-back")).toBeInTheDocument();
  });

  it("names three groups and counts the rest, and offers a Sort by select for the stacked layout, both directions", async () => {
    const s = server([shop({ groups: ["A", "B", "C", "D", "E"].map((n, i) => ({ id: i + 1, name: n, people: 1 })) })]);
    const { onPaging } = mount(s, { sort: "requests", dir: "desc" });
    expect(await screen.findByText("A, B, C and 2 more")).toBeInTheDocument();
    const sort = screen.getByLabelText("Sort by") as HTMLSelectElement;
    expect(sort.value).toBe("requests:desc");
    expect([...sort.options].map((o) => o.text)).not.toContain("Members, most first");
    expect([...sort.options].map((o) => o.text)).toContain("Memories, most first");
    expect([...sort.options].map((o) => o.text)).toContain("Project, Z to A");
    fireEvent.change(sort, { target: { value: "name:desc" } });
    expect(onPaging).toHaveBeenCalledWith({ sort: "name", dir: "desc", page: 1 });
  });

  it("shows No maintainer where a project has none, and sorts by a column", async () => {
    const s = server([shop({ maint: [] })]);
    const { onPaging } = mount(s);
    expect(await screen.findByText("No maintainer")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Requests/ }));
    expect(onPaging).toHaveBeenCalledWith({ sort: "requests", dir: "asc", page: 1 });
    expect(screen.queryByRole("button", { name: /Members/ })).toBeNull();
  });

  it("adds a project by a typed name, refuses a bad one before asking, and shows the server's refusal", async () => {
    const s = server([]);
    mount(s);
    const field = await screen.findByLabelText("Repository name");
    fireEvent.change(field, { target: { value: "bad name" } });
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(await screen.findByText("Use letters, digits and hyphens only, 1 to 60 of them.")).toBeInTheDocument();
    expect(s.calls.some((c) => c.startsWith("POST"))).toBe(false);
    s.errors["POST /brain/projects"] = [409, "A project is already called shop"];
    fireEvent.change(field, { target: { value: "shop" } });
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    expect(await screen.findByText("A project is already called shop")).toBeInTheDocument();
    delete s.errors["POST /brain/projects"];
    fireEvent.click(screen.getByRole("button", { name: "Add project" }));
    await waitFor(() => expect(s.calls).toContain('POST /brain/projects {"name":"shop"}'));
    expect(await screen.findByRole("button", { name: "Manage shop" })).toBeInTheDocument();
  });
});

describe("one project", () => {
  it("shows the mockup's summary row: Memories, Requests waiting, Flagged, Recently deleted and Members (#1681)", async () => {
    // Six memories, one in Recently deleted, two of the rest flagged: the page keeps five.
    mount(server([shop({ requests: 4, memories: 6, trashed: 1, flagged: 2 })]));
    await manage("shop");
    // The one group holds 2 people, so the project has 2 members.
    expect(await screen.findByTestId("project-counts")).toHaveTextContent("5Memories4Requests waiting2Flagged1Recently deleted2Members");
  });

  it("adds a repository name, and removes one after asking, never the last", async () => {
    const s = server([shop()]);
    mount(s);
    await manage("shop");
    fireEvent.change(await screen.findByLabelText("Another repository name"), { target: { value: "shop-api" } });
    fireEvent.click(screen.getByRole("button", { name: "Add name" }));
    await waitFor(() => expect(s.calls).toContain('PUT /brain/projects/1/names {"name":"shop-api"}'));
    fireEvent.click(await screen.findByRole("button", { name: "Remove the name shop-api" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Remove the name shop-api?");
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(s.calls).toContain("DELETE /brain/projects/1/names/shop-api"));
    s.projects[0]!.names = ["shop"];
    fireEvent.click(await screen.findByRole("button", { name: "Add name" }));
    expect(await screen.findByText("Enter a repository name.")).toBeInTheDocument();
  });

  it("disables Move and Remove for a project's only name and says why", async () => {
    mount(server([shop({ names: ["shop"] })]));
    await manage("shop");
    expect(await screen.findByRole("button", { name: "Remove the name shop" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move shop to another project" })).toBeDisabled();
    const why = screen.getByText("A project keeps at least one name, so this one cannot be moved or removed.");
    // The reason is what both disabled buttons are described by.
    expect(screen.getByRole("button", { name: "Remove the name shop" })).toHaveAttribute("aria-describedby", why.id);
    expect(screen.getByRole("button", { name: "Move shop to another project" })).toHaveAttribute("aria-describedby", why.id);
  });

  it("moves a name to the project picked by search", async () => {
    const s = server([shop(), shop({ id: 2, name: "docs", names: ["docs"], groups: [] })]);
    mount(s);
    await manage("shop");
    fireEvent.click(await screen.findByRole("button", { name: "Move shop-web to another project" }));
    const input = await screen.findByLabelText("Move it to");
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole("option", { name: /docs/ }));
    fireEvent.click(screen.getByTestId("project-move-yes"));
    await waitFor(() => expect(s.calls).toContain('PUT /brain/projects/2/names {"name":"shop-web","move":true}'));
  });

  it("assigns a group found by search, and removes one after asking", async () => {
    const s = server([shop({ groups: [] })]);
    mount(s);
    await manage("shop");
    expect(await screen.findByTestId("project-no-groups")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Assign a group"));
    // A group the server says the project has is marked, whatever page of the assigned list is shown.
    expect(await screen.findByRole("option", { name: /Late/ })).toHaveTextContent("Already assigned");
    fireEvent.click(await screen.findByRole("option", { name: /Crew/ }));
    await waitFor(() => expect(s.calls).toContain("PUT /brain/projects/1/groups/5"));
    fireEvent.click(await screen.findByRole("button", { name: "Remove the Crew group" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("3 people in it stop being members of shop");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("recorded in the project's change record and the Admin log");
    expect(screen.getByRole("alertdialog")).not.toHaveTextContent("told");
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(s.calls).toContain("DELETE /brain/projects/1/groups/5"));
  });

  it("appoints a maintainer, offers no removal for an Admin who is a member, and warns when there is none", async () => {
    const s = server([shop({ maint: [] })]);
    mount(s);
    await manage("shop");
    expect(await screen.findByTestId("project-no-maintainer")).toHaveTextContent("No maintainer.");
    fireEvent.click(screen.getByLabelText("Appoint a maintainer"));
    fireEvent.click(await screen.findByRole("option", { name: /ann/ }));
    await waitFor(() => expect(s.calls).toContain("PUT /brain/projects/1/maintainers/7"));
    expect(await screen.findByRole("button", { name: "Remove ann as a maintainer" })).toBeInTheDocument();
    cleanup();
    mount(server([shop()]));
    await manage("shop");
    expect(await screen.findByText(/An Admin and a member, so a maintainer\. In Web/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove dee as a maintainer" })).toBeNull();
  });

  it("says whether the Admin is a member, marks them among the maintainers, and names the people in each group", async () => {
    mount(server([shop()], { viewerMember: true, viewerId: 3 }));
    await manage("shop");
    expect(await screen.findByText("You are a member, so you are one of its maintainers.")).toBeInTheDocument();
    const maintainers = await screen.findByTestId("project-maintainers");
    expect(within(maintainers).getByText("You")).toBeInTheDocument();
    expect(within(await screen.findByTestId("project-groups")).getByText("2 people: ann, bo")).toBeInTheDocument();
    cleanup();
    mount(server([shop()]));
    await manage("shop");
    expect(await screen.findByText("You are not a member of this project.")).toBeInTheDocument();
  });

  it("keeps the suggestion lists unclipped, and filters a long list of groups by name", async () => {
    const many = Array.from({ length: 26 }, (_, i) => ({ id: i + 10, name: `Team ${i + 1}`, people: 1 }));
    const s = server([shop({ groups: many })]);
    mount(s);
    await manage("shop");
    // The panel around each search-to-pick lets its list show past the panel's edge.
    expect((await screen.findByLabelText("Assign a group")).closest(".panel")).toHaveClass("mm-pop");
    expect(screen.getByLabelText("Appoint a maintainer").closest(".panel")).toHaveClass("mm-pop");
    // Only a long list has a filter; the maintainers list is short.
    expect(screen.queryByLabelText("Filter maintainers")).toBeNull();
    fireEvent.change(await screen.findByLabelText("Filter assigned groups"), { target: { value: "team 26" } });
    expect(await screen.findByText("1 match")).toBeInTheDocument();
    expect(within(screen.getByTestId("project-groups")).getAllByRole("listitem")).toHaveLength(1);
    expect(s.calls.length).toBeGreaterThan(0);
  });

  it("will not appoint while nobody is a member, and says to assign a group first", async () => {
    mount(server([shop({ groups: [], maint: [] })], { memberCount: 0 }));
    await manage("shop");
    expect(await screen.findByLabelText("Appoint a maintainer")).toBeDisabled();
    expect(screen.getByText("Assign a group first. A maintainer is a member.")).toBeInTheDocument();
  });

  it("renames, and refuses a bad name before asking", async () => {
    const s = server([shop()]);
    mount(s);
    await manage("shop");
    fireEvent.click(await screen.findByTestId("project-rename"));
    const field = await screen.findByLabelText("Display name");
    fireEvent.change(field, { target: { value: "bad name" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(await screen.findByText("Use letters, digits and hyphens only, 1 to 60 of them.")).toBeInTheDocument();
    fireEvent.change(field, { target: { value: "storefront" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(s.calls).toContain('PUT /brain/projects/1 {"name":"storefront"}'));
    expect(await screen.findByRole("heading", { name: "storefront" })).toBeInTheDocument();
  });

  it("fills in the current name to rename only when it is a name that can be typed, else leaves the field empty with the rule shown", async () => {
    mount(server([shop()]));
    await manage("shop");
    fireEvent.click(await screen.findByTestId("project-rename"));
    expect(await screen.findByLabelText("Display name")).toHaveValue("shop");
    cleanup();
    mount(server([shop({ name: "web.api_2", names: ["web.api_2"] })]));
    await manage("web.api_2");
    fireEvent.click(await screen.findByTestId("project-rename"));
    expect(await screen.findByLabelText("Display name")).toHaveValue("");
    expect(screen.getByText(/Letters, digits and hyphens, at most 60/)).toBeInTheDocument();
  });

  it("deletes an empty project after asking and returns to the list, and keeps Delete off for one that holds memories", async () => {
    const s = server([shop()]);
    mount(s);
    await manage("shop");
    fireEvent.click(await screen.findByTestId("project-delete"));
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(s.calls).toContain("DELETE /brain/projects/1"));
    expect(await screen.findByText("No projects yet")).toBeInTheDocument();
    cleanup();
    mount(server([shop({ memories: 2 })]));
    await manage("shop");
    expect(await screen.findByTestId("project-delete")).toBeDisabled();
    expect(screen.getByText(/It holds 2 memories, counting Recently deleted/)).toBeInTheDocument();
  });

  it("shows the server's refusal in words and leaves the page as it was, and an Admin lock goes back to the sign-in", async () => {
    const s = server([shop()]);
    const { onLocked } = mount(s);
    await manage("shop");
    s.errors["DELETE /brain/projects/1/groups/2"] = [409, "Something is wrong with that group"];
    fireEvent.click(await screen.findByRole("button", { name: "Remove the Web group" }));
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    expect((await screen.findAllByText("Something is wrong with that group")).length).toBeGreaterThan(0);
    s.errors["DELETE /brain/projects/1/groups/2"] = [401, "locked"];
    fireEvent.click(screen.getByTestId("project-confirm-yes"));
    await waitFor(() => expect(onLocked).toHaveBeenCalled());
  });

  it("goes back to the list", async () => {
    mount(server([shop()]));
    await manage("shop");
    fireEvent.click(await screen.findByTestId("project-back"));
    expect(await screen.findByRole("table", { name: "Memory projects" })).toBeInTheDocument();
  });

  it("offers Open memories and Project log, which read the project's memories or log (#1403) and come back to the project", async () => {
    const s = server([shop()]);
    mount(s);
    await manage("shop");
    // Reading is a told read for an Admin who is not a member: the question is the page's, so the list is read only after a yes.
    expect(await screen.findByTestId("project-open-memories")).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(screen.getByTestId("project-open-memories"));
    await waitFor(() => expect(s.calls).toContain("GET /brain/projects/1/memories"));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("project-open-log")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("project-open-log"));
    await waitFor(() => expect(s.calls).toContain("GET /brain/projects/1/log"));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByTestId("project-rename")).toBeInTheDocument();
  });

  it("opens a project's memories from its row, with a Memories button next to Manage that names a dialog only for an Admin who is not a member, and comes back to the list (#1681)", async () => {
    const s = server([shop()]);
    mount(s);
    const button = await screen.findByRole("button", { name: "Open shop's memories" });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(button);
    await waitFor(() => expect(s.calls).toContain("GET /brain/projects/1/memories"));
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(await screen.findByRole("table", { name: "Memory projects" })).toBeInTheDocument();
    cleanup();
    mount(server([shop()], { viewerMember: true }));
    expect(await screen.findByRole("button", { name: "Open shop's memories" })).not.toHaveAttribute("aria-haspopup");
  });

  it("opens a member's memories with no question, so the button does not say it opens a dialog", async () => {
    mount(server([shop()], { viewerMember: true }));
    await manage("shop");
    expect(await screen.findByTestId("project-open-memories")).not.toHaveAttribute("aria-haspopup");
    expect(screen.getByTestId("project-open-log")).not.toHaveAttribute("aria-haspopup");
  });
});
