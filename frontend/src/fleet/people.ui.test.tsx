import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within, fireEvent, cleanup } from "@testing-library/react";
import { FleetView } from "./FleetApp";
import { makeKpis, makeSession } from "./fixtures";
import { stateFrom } from "./testState";
import type { RespondApi } from "./respondApi";
import type { OwnerSpend, RespondMe, SessionView } from "./types";

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

const IDS: Record<string, number> = { "Ed E.": 1, "Priya N.": 2, "Dana K.": 3 };
const S = (id: string, owner: string | null, over: Partial<SessionView> = {}) => makeSession({ id, name: `${id}-proj`, owner, ownerId: owner ? IDS[owner] ?? null : null, ...over });
const fleet: SessionView[] = [
  S("ed1", "Ed E.", { ownerGroup: "Frontend", machine: { name: "eds-mbp", id: "aaaa0001" } }),
  S("ed2", "Ed E.", { ownerGroup: "Frontend", machine: { name: "build-01", id: "bbbb0002" }, status: "waiting" }),
  S("pr1", "Priya N.", { ownerGroup: "Backend", machine: { name: "priya-mbp", id: "cccc0003" }, status: "stale" }),
  S("da1", "Dana K.", { ownerGroup: null, machine: { name: "dana-mbp", id: "dddd0004" } }),
  S("ad1", "Admin"),
  S("un1", null),
];
const spend: OwnerSpend[] = [
  { owner: "Priya N.", group: "Backend", costUsd: 8 },
  { owner: "Ed E.", group: "Frontend", costUsd: 6 },
  { owner: "Dana K.", group: null, costUsd: 4 },
  { owner: "Admin", group: null, costUsd: 1 },
  { owner: null, group: null, costUsd: 1 },
];
const signedOut: RespondMe = { enabled: true, signedIn: false, name: null, id: null, admin: false };
const signedInAs = (name: string, admin = false): RespondMe => ({ enabled: true, signedIn: true, name, id: IDS[name] ?? null, admin });
// Who is signed in comes from the browser's respond sign-in (#245); a fake API stands in for the server.
const view = (sessions = fleet, me: RespondMe = signedOut) =>
  render(
    <FleetView
      state={stateFrom({ sessions, kpis: makeKpis({ costToday: 20, costTodayByOwner: spend }), features: { "activity-feed": true, respond: true } })}
      respondApi={{ me: async () => me } as unknown as RespondApi}
    />,
  );
const bands = (c: HTMLElement) => [...c.querySelectorAll(".bands > section")].map((b) => b.getAttribute("aria-label"));
const band = (name: string) => screen.getByRole("region", { name });
const rail = () => screen.getByRole("navigation", { name: "Orchestrators" });

describe("people view", () => {
  it("stays the plain wall while no session reports a person, even with Admin and unowned sessions", () => {
    const { container } = view([S("ad1", "Admin"), S("un1", null)]);
    expect(screen.queryByRole("group", { name: "Group by" })).toBeNull();
    expect(screen.queryByRole("group", { name: "People view" })).toBeNull();
    expect(screen.queryByText("Spend today, by person")).toBeNull();
    expect(container.querySelector(".bands")).toBeNull();
    expect(container.querySelectorAll(".wall .card")).toHaveLength(2);
    expect(container.querySelector(".card .owner")).toBeNull();
  });

  it("shows a band per person with counts, attention and share of today's spend, then Admin and Unassigned", () => {
    const { container } = view();
    expect(bands(container)).toEqual(["Priya N.", "Ed E.", "Dana K.", "Admin", "Unassigned"]);
    const ed = band("Ed E.");
    expect(within(ed).getByText("2 live")).toBeInTheDocument();
    expect(within(ed).getByText("1 waiting")).toBeInTheDocument();
    expect(within(ed).getByText("$6.00")).toBeInTheDocument();
    expect(within(ed).getByText("30%")).toBeInTheDocument();
    expect(within(ed).getByText("Frontend")).toBeInTheDocument();
    expect(within(band("Priya N.")).getByText("1 stale")).toBeInTheDocument();
    // One band for one person on two machines; each card says which machine it runs on.
    expect(within(ed).getByText("eds-mbp, build-01")).toBeInTheDocument();
    expect(within(ed).getAllByRole("button").filter((b) => b.classList.contains("card"))).toHaveLength(2);
    expect([...ed.querySelectorAll(".card .mach")].map((e) => e.textContent)).toEqual(["on eds-mbp", "on build-01"]);
    expect(ed.querySelector(".card .owner .nm")).toBeNull();
  });

  // #207: a person's band shared the class `band` with the card's status band, so it picked up that rule's flex row, padding and tint.
  it("a person's or group's band has its own class, apart from the card's status band", () => {
    const { container } = view();
    const sections = [...container.querySelectorAll(".bands > section")];
    expect(sections.length).toBeGreaterThan(0);
    for (const s of sections) {
      expect(s).toHaveClass("pband");
      expect(s).not.toHaveClass("band");
    }
    fireEvent.click(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "Group" }));
    for (const s of container.querySelectorAll(".bands > section")) expect(s).toHaveClass("pband");
    const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8");
    expect(css).toMatch(/^\.podium \.pband \{/m);
    expect(css).not.toMatch(/^\.podium \.band \{ min-width: 0; \}/m);
  });

  it("collapses a band to its header and remembers it", () => {
    view();
    const head = within(band("Ed E.")).getAllByRole("button", { expanded: true })[0]!;
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(within(band("Ed E.")).getByText("2 hidden")).toBeInTheDocument();
    expect(document.getElementById(head.getAttribute("aria-controls")!)).not.toBeVisible();
    cleanup();
    view();
    expect(within(band("Ed E.")).getAllByRole("button", { expanded: false })).toHaveLength(1);
  });

  // #1491: a person in two groups is under both, the totals are not doubled, and the band says whose spend is counted elsewhere.
  describe("a person in several groups (#1491)", () => {
    const PLAT = { id: 31, name: "Platform" };
    const DEV = { id: 32, name: "Devops" };
    const several: SessionView[] = [
      S("ed1", "Ed E.", { ownerGroup: "Platform", ownerGroups: [PLAT, DEV] }),
      S("pr1", "Priya N.", { ownerGroup: "Devops", ownerGroups: [DEV], status: "stale" }),
    ];
    const money: OwnerSpend[] = [
      { owner: "Ed E.", group: "Platform", costUsd: 6 },
      { owner: "Priya N.", group: "Devops", costUsd: 8 },
    ];
    const open = (me: RespondMe = signedOut) => {
      const r = render(
        <FleetView
          state={stateFrom({ sessions: several, kpis: makeKpis({ costToday: 14, costTodayByOwner: money }), features: { "activity-feed": true, respond: true } })}
          respondApi={{ me: async () => me } as unknown as RespondApi}
        />,
      );
      fireEvent.click(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "Group" }));
      return r;
    };

    it("lists the person's card under each group, once in the rail's row of each, and counts the spend once", () => {
      const { container } = open();
      expect(bands(container)).toEqual(["Devops", "Platform"]);
      expect(within(band("Platform")).getAllByText("ed1-proj")).toHaveLength(1);
      expect(within(band("Devops")).getAllByText("ed1-proj")).toHaveLength(1);
      expect(within(band("Devops")).getByText("$8.00")).toBeInTheDocument();
      expect(within(band("Platform")).getByText("$6.00")).toBeInTheDocument();
      // The rail lists the same orchestrator under both groups.
      expect(within(rail()).getAllByText("ed1-proj")).toHaveLength(2);
      // Devops holds Ed's session but not his spend, and says so where the total could be misread.
      expect(within(band("Devops")).getByText("1 person is counted in another group")).toBeInTheDocument();
      expect(within(band("Platform")).queryByText(/counted in another group/)).toBeNull();
      expect(within(band("Devops")).getByText("Share of today's spend").closest(".spend")!.getAttribute("title")).toContain("Ed E. (Platform)");
    });

    it("shows every group of a person on their band when grouped by person", () => {
      open();
      fireEvent.click(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "People" }));
      const ed = band("Ed E.");
      expect([...ed.querySelectorAll(".who .chip")].map((c) => c.textContent)).toEqual(["Platform", "Devops"]);
    });

    it("narrows the wall to one group by picking it in the rail, and a person in both is in either", () => {
      const { container } = open();
      fireEvent.click(within(rail()).getByRole("button", { name: /Devops/ }));
      expect(bands(container)).toEqual(["Devops"]);
      expect(within(band("Devops")).getAllByText(/-proj/)).toHaveLength(2);
    });
  });

  it("groups by group: a band per group naming each card's owner, No group last, and no band for a group with nobody live", () => {
    const { container } = view();
    fireEvent.click(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "Group" }));
    expect(bands(container)).toEqual(["Backend", "Frontend", "No group"]);
    const ng = band("No group");
    expect([...ng.querySelectorAll(".card .owner .nm")].map((e) => e.textContent).sort()).toEqual(["Admin", "Dana K.", "Unassigned"]);
    expect(within(band("Frontend")).getByText("Ed E.", { selector: ".h" })).toBeInTheDocument();
    expect(screen.queryByText("Spend today, by group")).toBeNull();
  });

  it("group by All is the flat wall with each card's owner", () => {
    const { container } = view();
    fireEvent.click(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "All" }));
    expect(container.querySelector(".bands")).toBeNull();
    expect(screen.queryByRole("group", { name: "Order by" })).toBeNull();
    expect(container.querySelectorAll(".wall .card .owner .nm")).toHaveLength(6);
  });

  it("orders bands by spend or by name", () => {
    const { container } = view();
    const order = within(screen.getByRole("group", { name: "Order by" }));
    fireEvent.click(order.getByRole("button", { name: "Name" }));
    expect(bands(container)).toEqual(["Dana K.", "Ed E.", "Priya N.", "Admin", "Unassigned"]);
    fireEvent.click(order.getByRole("button", { name: "Spend" }));
    expect(bands(container)).toEqual(["Priya N.", "Ed E.", "Dana K.", "Admin", "Unassigned"]);
  });

  it("clicking a person in the left list narrows the wall and the list to them, and All orchestrators undoes it", () => {
    const { container } = view();
    fireEvent.click(within(rail()).getByRole("button", { name: /Priya N\./, pressed: false }));
    expect(bands(container)).toEqual(["Priya N."]);
    expect(within(rail()).queryByText("ed1-proj")).toBeNull();
    expect(screen.queryByText(/Showing Priya/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show everyone" })).toBeNull();
    fireEvent.click(within(rail()).getByRole("button", { name: /All orchestrators/ }));
    expect(bands(container)).toHaveLength(5);
  });

  // #245: the people controls share the toolbar's one row, and who "me" is comes from the sign-in.
  it("puts Group by, Order by, Sort by and the status filter in one control row", () => {
    const { container } = view();
    const row = container.querySelector(".tools.has-people")!;
    expect(row).not.toBeNull();
    for (const el of [screen.getByRole("group", { name: "Filter by status" }), screen.getByLabelText("Sort by"), screen.getByRole("group", { name: "Group by" }), screen.getByRole("group", { name: "Order by" })]) {
      expect(row.contains(el)).toBe(true);
    }
    expect(container.querySelectorAll(".tools")).toHaveLength(1);
    expect(screen.queryByLabelText("You are")).toBeNull();
    expect(screen.queryByRole("button", { name: "Only me" })).toBeNull();
  });

  it("says what the caption says in an info button, for when the words do not fit", () => {
    view();
    expect(screen.getByRole("button", { name: /^6 shown, \d+ cleared today$/ })).toBeInTheDocument();
  });

  it("signed out: no Me choice, no you tag, and the stored name is no longer read", async () => {
    window.localStorage.setItem("podium.me", JSON.stringify("Dana K."));
    const { container } = view();
    const by = within(screen.getByRole("group", { name: "Group by" }));
    expect(by.queryByRole("button", { name: "Me" })).toBeNull();
    expect(by.getAllByRole("button").map((b) => b.textContent)).toEqual(["People", "Group", "All"]);
    expect(bands(container)[0]).toBe("Priya N.");
    expect(screen.queryByText("you")).toBeNull();
  });

  it("signed in as a person: Me appears, that person's band leads, and Me is a flat wall of their own orchestrators", async () => {
    const { container } = view(fleet, signedInAs("Dana K."));
    const by = within(screen.getByRole("group", { name: "Group by" }));
    const me = await by.findByRole("button", { name: "Me" });
    expect(bands(container)[0]).toBe("Dana K.");
    expect(within(band("Dana K.")).getByText("you")).toBeInTheDocument();
    fireEvent.click(me);
    expect(me).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector(".bands")).toBeNull();
    expect(container.querySelectorAll(".wall .card")).toHaveLength(1);
    expect(screen.queryByRole("group", { name: "Order by" })).toBeNull();
    expect(container.querySelector(".wall .card .owner .nm")).toBeNull();
    // The choice is remembered like the others.
    expect(JSON.parse(window.localStorage.getItem("podium.people")!).groupBy).toBe("me");
  });

  it("a remembered Me falls back to People when nobody is signed in", () => {
    window.localStorage.setItem("podium.people", JSON.stringify({ groupBy: "me", order: "attention", collapsed: [] }));
    const { container } = view();
    expect(bands(container)).toHaveLength(5);
    expect(within(screen.getByRole("group", { name: "Group by" })).getByRole("button", { name: "People" })).toHaveAttribute("aria-pressed", "true");
  });

  it("signed in as Admin: no Me, because Admin is not a person", async () => {
    view(fleet, signedInAs("Admin", true));
    await screen.findByRole("group", { name: "Group by" });
    await new Promise((r) => setTimeout(r, 0));
    expect(within(screen.getByRole("group", { name: "Group by" })).queryByRole("button", { name: "Me" })).toBeNull();
  });

  it("has no spend block in the right panel: spend by person lives in Admin > Spend (#239)", () => {
    view();
    expect(screen.queryByRole("region", { name: /Spend today/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Table" })).toBeNull();
    expect(within(screen.getByRole("complementary", { name: "Activity and agent detail" })).queryByText(/Spend today/)).toBeNull();
  });

  it("draws a hostile name as text", () => {
    const { container } = view([S("x1", '<img src=x onerror="alert(1)">', { machine: { name: "<b>host</b>", id: "abcd" } })]);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getAllByText('<img src=x onerror="alert(1)">').length).toBeGreaterThan(0);
    expect(screen.getAllByText("<b>host</b>").length).toBeGreaterThan(0);
  });
});
