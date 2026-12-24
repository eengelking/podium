import { describe, it, expect } from "vitest";
import { makeSession } from "./fixtures";
import {
  buildUnits,
  GROUP_BYS,
  isFlat,
  filterByPeople,
  initials,
  machineLabels,
  meFilter,
  NO_FILTER,
  orderUnits,
  peopleActive,
  sharePct,
  spendRows,
  type Unit,
} from "./people";
import { parsePrefs, DEFAULT_PREFS } from "./usePeoplePrefs";
import type { OwnerSpend, SessionView } from "./types";

const m = (name: string, id: string) => ({ name, id });
// A person is their id (#1284); the name is only text.
const IDS: Record<string, number> = { "Ed E.": 1, "Priya N.": 2, "Dana K.": 3, "Marcus T.": 4 };
const ME = (name: string) => ({ id: IDS[name]!, name });
const S = (id: string, owner: string | null, over: Partial<SessionView> = {}) => makeSession({ id, name: id, owner, ownerId: owner ? IDS[owner] ?? null : null, ...over });

// A group is its id (#1491); the name is only text.
const FE = { id: 11, name: "Frontend" };
const BE = { id: 12, name: "Backend" };
const sessions: SessionView[] = [
  S("ed1", "Ed E.", { ownerGroup: "Frontend", ownerGroups: [FE], machine: m("eds-mbp", "aaaa0001"), status: "running" }),
  S("ed2", "Ed E.", { ownerGroup: "Frontend", ownerGroups: [FE], machine: m("build-01", "bbbb0002"), status: "waiting" }),
  S("pr1", "Priya N.", { ownerGroup: "Backend", ownerGroups: [BE], machine: m("priya-mbp", "cccc0003"), status: "stale" }),
  S("pr2", "Priya N.", { ownerGroup: "Backend", ownerGroups: [BE], machine: m("priya-mbp", "cccc0003"), status: "waiting" }),
  S("da1", "Dana K.", { ownerGroup: "Backend", ownerGroups: [BE], machine: m("dana-mbp", "dddd0004") }),
  S("ma1", "Marcus T.", { ownerGroup: null, machine: m("build-01", "eeee0005"), status: "done" }),
  S("ad1", "Admin"),
  S("un1", null),
];
const spend: OwnerSpend[] = [
  { owner: "Marcus T.", group: null, costUsd: 12 },
  { owner: "Priya N.", group: "Backend", costUsd: 8 },
  { owner: "Ed E.", group: "Frontend", costUsd: 6 },
  { owner: "Dana K.", group: "Backend", costUsd: 3 },
  { owner: "Admin", group: null, costUsd: 0.5 },
  { owner: null, group: null, costUsd: 0.25 },
  { owner: "Gone G.", group: "Data", costUsd: 2 },
];
const keys = (u: Unit[]) => u.map((x) => x.key);

describe("people view logic", () => {
  it("switches on only once a live session belongs to a named person", () => {
    expect(peopleActive([])).toBe(false);
    expect(peopleActive([S("a", null), S("b", "Admin")])).toBe(false);
    expect(peopleActive([S("a", null), S("c", "Dana K.")])).toBe(true);
  });

  it("makes one band per person, plus Admin and Unassigned, with counts and today's spend", () => {
    const units = buildUnits(sessions, "people", spend, null);
    const ed = units.find((u) => u.key === "p:Ed E.")!;
    expect(ed).toMatchObject({ kind: "person", name: "Ed E.", live: 2, waiting: 1, stale: 0, spend: 6, group: "Frontend", mine: false });
    expect(ed.sessions.map((s) => s.id)).toEqual(["ed1", "ed2"]);
    expect(units.find((u) => u.key === "p:Priya N.")).toMatchObject({ waiting: 1, stale: 1, spend: 8 });
    expect(units.find((u) => u.key === "p:Marcus T.")).toMatchObject({ live: 0, spend: 12 });
    expect(units.find((u) => u.key === "admin")).toMatchObject({ kind: "admin", name: "Admin", spend: 0.5 });
    expect(units.find((u) => u.key === "unassigned")).toMatchObject({ kind: "unassigned", name: "Unassigned", spend: 0.25 });
    // A person with spend today but no live session has no band.
    expect(units.some((u) => u.name === "Gone G.")).toBe(false);
  });

  it("one person on two machines is one band", () => {
    const units = buildUnits(sessions, "people", spend, null);
    expect(units.filter((u) => u.name === "Ed E.")).toHaveLength(1);
  });

  it("groups by group, with No group for people without one and for Admin and Unassigned; an empty group has no band", () => {
    const units = buildUnits(sessions, "group", spend, ME("Dana K."));
    expect(keys(orderUnits(units, "name"))).toEqual(["g:12", "g:11", "nogroup"]);
    const be = units.find((u) => u.key === "g:12")!;
    expect(be).toMatchObject({ kind: "group", members: ["Dana K.", "Priya N."], spend: 11, mine: true });
    expect(units.find((u) => u.key === "nogroup")).toMatchObject({ kind: "nogroup", name: "No group", members: ["Marcus T."], spend: 12.75, mine: false });
    expect(units.find((u) => u.key === "g:11")!.mine).toBe(false);
  });

  describe("a person in several groups (#1491)", () => {
    // Maya is in Platform first and Devops second; Sam only in Devops. Spend is split by main group, so Maya's is Platform's.
    const PLAT = { id: 21, name: "platform" };
    const DEV = { id: 22, name: "devops" };
    const maya = S("m1", "Marcus T.", { ownerGroup: "platform", ownerGroups: [PLAT, DEV] });
    const sam = S("s1", "Dana K.", { ownerGroup: "devops", ownerGroups: [DEV] });
    const several = [maya, sam, S("m2", "Marcus T.", { ownerGroup: "platform", ownerGroups: [PLAT, DEV], status: "waiting" })];
    const money: OwnerSpend[] = [
      { owner: "Marcus T.", group: "platform", costUsd: 10 },
      { owner: "Dana K.", group: "devops", costUsd: 4 },
    ];

    it("puts the person's sessions in the band of each group, by id, and counts each session once in a band", () => {
      const units = buildUnits(several, "group", money, null);
      expect(keys(orderUnits(units, "name"))).toEqual(["g:22", "g:21"]);
      expect(units.find((u) => u.key === "g:21")!.sessions.map((x) => x.id)).toEqual(["m1", "m2"]);
      expect(units.find((u) => u.key === "g:22")!.sessions.map((x) => x.id)).toEqual(["m1", "s1", "m2"]);
      expect(units.find((u) => u.key === "g:22")).toMatchObject({ groupId: 22, name: "devops", members: ["Dana K.", "Marcus T."], live: 3, waiting: 1 });
    });

    it("counts the spend once, in the main group, and says whose is counted in another group", () => {
      const units = buildUnits(several, "group", money, null);
      expect(units.map((u) => u.spend).reduce((n, v) => n + v, 0)).toBe(14);
      expect(units.find((u) => u.key === "g:21")).toMatchObject({ spend: 10, elsewhere: [] });
      expect(units.find((u) => u.key === "g:22")).toMatchObject({ spend: 4, elsewhere: [{ person: "Marcus T.", group: "platform" }] });
      // The spend page splits by main group too, so its total is the same.
      expect(spendRows(money, several, "group").map((r) => [r.name, r.spend, r.sessions])).toEqual([["platform", 10, 2], ["devops", 4, 1]]);
    });

    it("shows a rename under the same band key, because the band is the group's id", () => {
      const renamed = several.map((x) => ({ ...x, ownerGroups: x.ownerGroups.map((g) => (g.id === 22 ? { id: 22, name: "ops" } : g)), ownerGroup: x.ownerGroup === "devops" ? "ops" : x.ownerGroup }));
      const units = buildUnits(renamed, "group", [{ owner: "Dana K.", group: "ops", costUsd: 4 }], null);
      expect(units.find((u) => u.key === "g:22")).toMatchObject({ name: "ops", spend: 4 });
    });

    it("lists a person's every group on their band when grouped by person", () => {
      const units = buildUnits(several, "people", money, null);
      expect(units.find((u) => u.key === "p:Marcus T.")).toMatchObject({ group: "platform", groups: [PLAT, DEV], spend: 10 });
      expect(units.find((u) => u.key === "p:Dana K.")!.groups).toEqual([DEV]);
    });

    it("filters by any one group the person is in, and marks every group of the viewer's as theirs", () => {
      const ids = (f: string) => filterByPeople(several, { person: null, group: f }).map((x) => x.id);
      expect(ids("g:21")).toEqual(["m1", "m2"]);
      expect(ids("g:22")).toEqual(["m1", "s1", "m2"]);
      expect(ids("nogroup")).toEqual([]);
      const units = buildUnits(several, "group", money, ME("Marcus T."));
      expect(units.map((u) => [u.key, u.mine])).toEqual([["g:21", true], ["g:22", true]]);
      // No live session of mine: the main group in the spend split is the one marked.
      const noLive = buildUnits([sam], "group", money, { id: 4, name: "Dana K." });
      expect(noLive.map((u) => [u.key, u.mine])).toEqual([["g:22", true]]);
      // Neither a live session nor a spend row of the viewer's group: not theirs, and a name that matches only the main group in the split is theirs.
      expect(buildUnits(several, "group", [{ owner: "Gone G.", group: "devops", costUsd: 1 }], { id: 99, name: "Gone G." }).map((u) => [u.key, u.mine])).toEqual([["g:21", false], ["g:22", true]]);
    });
  });

  it("marks No group as the viewer's when the viewer has no group", () => {
    const units = buildUnits(sessions, "group", spend, ME("Marcus T."));
    expect(units.find((u) => u.key === "nogroup")!.mine).toBe(true);
  });

  it("has no bands for None", () => {
    expect(buildUnits(sessions, "none", spend, null)).toEqual([]);
    expect(buildUnits(sessions, "me", spend, ME("Ed E."))).toEqual([]);
    expect(GROUP_BYS.none).toBe("All");
    expect([isFlat("none"), isFlat("me"), isFlat("people"), isFlat("group")]).toEqual([true, true, false, false]);
  });

  it("orders by attention with the viewer first, by spend, or by name, and keeps Admin and Unassigned last", () => {
    const units = buildUnits(sessions, "people", spend, null);
    expect(keys(orderUnits(units, "attention"))).toEqual(["p:Priya N.", "p:Ed E.", "p:Marcus T.", "p:Dana K.", "admin", "unassigned"]);
    const mine = buildUnits(sessions, "people", spend, ME("Dana K."));
    expect(keys(orderUnits(mine, "attention"))[0]).toBe("p:Dana K.");
    expect(keys(orderUnits(units, "spend"))).toEqual(["p:Marcus T.", "p:Priya N.", "p:Ed E.", "p:Dana K.", "admin", "unassigned"]);
    expect(keys(orderUnits(units, "name"))).toEqual(["p:Dana K.", "p:Ed E.", "p:Marcus T.", "p:Priya N.", "admin", "unassigned"]);
  });

  it("filters by a person, by a group, or not at all", () => {
    const ids = (l: SessionView[]) => l.map((s) => s.id);
    expect(ids(filterByPeople(sessions, NO_FILTER))).toHaveLength(sessions.length);
    expect(ids(filterByPeople(sessions, { person: "p:Priya N.", group: null }))).toEqual(["pr1", "pr2"]);
    expect(ids(filterByPeople(sessions, { person: "admin", group: null }))).toEqual(["ad1"]);
    expect(ids(filterByPeople(sessions, { person: null, group: "g:12" }))).toEqual(["pr1", "pr2", "da1"]);
    expect(ids(filterByPeople(sessions, { person: null, group: "nogroup" }))).toEqual(["ma1", "ad1", "un1"]);
  });

  it("narrows the Me wall to the viewer's own sessions by id", () => {
    expect(filterByPeople(sessions, meFilter(ME("Ed E."))).map((s) => s.id)).toEqual(["ed1", "ed2"]);
    expect(filterByPeople(sessions, meFilter({ id: 99, name: "Nobody" }))).toEqual([]);
  });

  it("does not hand a detached person's sessions to a same-named newcomer (#1284)", () => {
    // Ed E. was deleted: his sessions keep the name and have no owner id. A new person takes the name and gets id 50.
    const detached = [S("old1", "Ed E.", { ownerId: null, ownerGroup: "Frontend" }), S("new1", "Ed E.", { ownerId: 50 })];
    const newcomer = { id: 50, name: "Ed E." };
    expect(filterByPeople(detached, meFilter(newcomer)).map((s) => s.id)).toEqual(["new1"]);
    const units = buildUnits(detached, "people", [], { id: 51, name: "Ed E." });
    expect(units.find((u) => u.key === "p:Ed E.")!.mine).toBe(false);
    expect(buildUnits(detached, "people", [], newcomer).find((u) => u.key === "p:Ed E.")!.mine).toBe(true);
    expect(buildUnits([detached[0]!], "people", [], newcomer).find((u) => u.key === "p:Ed E.")!.mine).toBe(false);
  });

  it("labels machines by host name, adding the id where one person has two machines of one name", () => {
    const l = machineLabels([
      ...sessions,
      S("ed3", "Ed E.", { machine: m("eds-mbp", "ffff0006") }),
    ]);
    expect(l.get("ed1")).toBe("eds-mbp (aaaa)");
    expect(l.get("ed3")).toBe("eds-mbp (ffff)");
    expect(l.get("ed2")).toBe("build-01");
    // Two people on machines of the same name are told apart by the band, not the label.
    expect(l.get("ma1")).toBe("build-01");
    expect(l.has("ad1")).toBe(false);
  });

  it("totals today's spend per person or per group, with live counts, largest first", () => {
    const people = spendRows(spend, sessions, "people");
    expect(people.map((r) => [r.name, r.spend, r.sessions])).toEqual([
      ["Marcus T.", 12, 1],
      ["Priya N.", 8, 2],
      ["Ed E.", 6, 2],
      ["Dana K.", 3, 1],
      ["Gone G.", 2, 0],
      ["Admin", 0.5, 1],
      ["Unassigned", 0.25, 1],
    ]);
    expect(people.reduce((n, r) => n + r.spend, 0)).toBeCloseTo(31.75);
    expect(people.find((r) => r.name === "Priya N.")?.group).toBe("Backend");
    expect(spendRows(spend, sessions, "group").every((r) => r.group === null)).toBe(true);
    const groups = spendRows(spend, sessions, "group");
    expect(groups.map((r) => [r.name, r.spend, r.sessions])).toEqual([
      ["No group", 12.75, 3],
      ["Backend", 11, 3],
      ["Frontend", 6, 2],
      ["Data", 2, 0],
    ]);
  });

  it("makes monograms and shares", () => {
    expect(initials("Ed Engelking")).toBe("EE");
    expect(initials("priya")).toBe("P");
    expect(initials("Marcus T. Jones")).toBe("MT");
    expect(initials("  ")).toBe("?");
    expect(initials("Élodie (ops)")).toBe("ÉO");
    expect(sharePct(1, 3)).toBe(33);
    expect(sharePct(1, 0)).toBe(0);
  });

  it("reads stored choices defensively", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs({ groupBy: "group", order: "spend", spendView: "table", collapsed: ["people:admin", 4] })).toEqual({ groupBy: "group", order: "spend", collapsed: ["people:admin"] });
    expect(parsePrefs({ groupBy: "teams", order: "random", spendView: "pie", collapsed: "x" })).toEqual(DEFAULT_PREFS);
    // Inherited Object properties are not valid choices.
    expect(parsePrefs({ groupBy: "constructor", order: "toString" })).toEqual(DEFAULT_PREFS);
    // Me is a Group by choice (#245); it is stored like the others and only offered while someone is signed in.
    expect(parsePrefs({ groupBy: "me" }).groupBy).toBe("me");
  });
});
