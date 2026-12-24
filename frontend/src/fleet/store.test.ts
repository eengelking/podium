import { describe, it, expect } from "vitest";
import { EVENT_CAP, fleetReducer, initialState, type FleetState } from "./store";
import { makeEvent, makeKpis, makeSession, makeState } from "./fixtures";

function snap(over = {}): FleetState {
  return fleetReducer(initialState, { type: "snapshot", body: makeState(over) });
}

describe("fleetReducer", () => {
  it("counts a brain-access signal, and every snapshot, so My reporters reads the brain's switches again (#1395)", () => {
    const one = fleetReducer(initialState, { type: "brainAccess" });
    expect(one.brainAccessRev).toBe(1);
    expect(fleetReducer(one, { type: "brainAccess" }).brainAccessRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).brainAccessRev).toBe(2);
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).brainAccessRev).toBe(1);
    expect(fleetReducer(one, { type: "reads" }).brainAccessRev).toBe(1);
  });

  it("counts a credentials signal, and every snapshot, so My reporters reads its notices and history again (#1434)", () => {
    const one = fleetReducer(initialState, { type: "credentials" });
    expect(one.credentialsRev).toBe(1);
    expect(fleetReducer(one, { type: "credentials" }).credentialsRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).credentialsRev).toBe(2);
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).credentialsRev).toBe(1);
    expect(fleetReducer(one, { type: "brainAccess" }).credentialsRev).toBe(1);
  });

  it("counts a group-notices signal, and every snapshot, so the corner reads the notices a person is owed again (#1488)", () => {
    const one = fleetReducer(initialState, { type: "groupNotices" });
    expect(one.groupNoticesRev).toBe(1);
    expect(fleetReducer(one, { type: "groupNotices" }).groupNoticesRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).groupNoticesRev).toBe(2);
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).groupNoticesRev).toBe(1);
    expect(fleetReducer(one, { type: "credentials" }).groupNoticesRev).toBe(1);
  });

  it("counts an access-notices signal, a group-notices signal and every snapshot, so the corner reads the access notices and the Admin reads of a group channel again (#1433)", () => {
    const one = fleetReducer(initialState, { type: "accessNotices" });
    expect(one.accessNoticesRev).toBe(1);
    expect(fleetReducer(one, { type: "groupNotices" }).accessNoticesRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).accessNoticesRev).toBe(2);
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).accessNoticesRev).toBe(1);
    expect(fleetReducer(one, { type: "credentials" }).accessNoticesRev).toBe(1);
  });

  it("counts a replay signal, and every snapshot, so the owner reads again who is replaying their recordings (#1075)", () => {
    const one = fleetReducer(initialState, { type: "replay" });
    expect(one.replayRev).toBe(1);
    expect(fleetReducer(one, { type: "replay" }).replayRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).replayRev).toBe(2);
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).replayRev).toBe(1);
    expect(fleetReducer(one, { type: "chat" }).replayRev).toBe(1);
  });

  it("counts a chat signal, and every snapshot (so a reconnect too), so Chat reads again (#1034)", () => {
    const one = fleetReducer(initialState, { type: "chat" });
    expect(one.chatRev).toBe(1);
    expect(fleetReducer(one, { type: "chat" }).chatRev).toBe(2);
    expect(fleetReducer(one, { type: "snapshot", body: makeState() }).chatRev).toBe(2);
    // Nothing else moves it, so a tick does not make Chat read.
    expect(fleetReducer(one, { type: "tick", serverTime: 5, kpis: makeKpis() }).chatRev).toBe(1);
  });

  it("snapshot replaces everything and goes live", () => {
    const s = snap();
    expect(s.phase).toBe("live");
    expect(Object.keys(s.sessions)).toEqual(["s1"]);
    expect(s.events).toHaveLength(1);
    expect(s.kpis?.live).toBe(1);
    // a later snapshot without s1 marks it gone
    const s2 = fleetReducer(s, { type: "snapshot", body: makeState({ sessions: [], events: [] }) });
    expect(s2.sessions).toEqual({});
    expect(s2.gone.s1).toBe("done");
  });

  it("a later snapshot moves a person's groups on the same session, so a membership change, a rename or an archive shows with no refresh (#1491)", () => {
    const g = (id: number, name: string) => ({ id, name });
    const s = snap({ sessions: [makeSession({ id: "s1", owner: "Ed", ownerGroup: "web", ownerGroups: [g(1, "web"), g(2, "data")] })] });
    expect(s.sessions.s1!.ownerGroups.map((x) => x.name)).toEqual(["web", "data"]);
    const renamed = fleetReducer(s, { type: "snapshot", body: makeState({ sessions: [makeSession({ id: "s1", owner: "Ed", ownerGroup: "web", ownerGroups: [g(1, "web"), g(2, "analytics")] })] }) });
    expect(renamed.sessions.s1!.ownerGroups).toEqual([g(1, "web"), g(2, "analytics")]);
    const archived = fleetReducer(renamed, { type: "snapshot", body: makeState({ sessions: [makeSession({ id: "s1", owner: "Ed", ownerGroup: "analytics", ownerGroups: [g(2, "analytics")] })] }) });
    expect(archived.sessions.s1!.ownerGroups).toEqual([g(2, "analytics")]);
  });

  it("snapshot carries the Admin's feature flags, and keeps the last ones when a body has none", () => {
    expect(initialState.features).toEqual({});
    let s = snap({ features: { "activity-feed": false } });
    expect(s.features).toEqual({ "activity-feed": false });
    s = fleetReducer(s, { type: "snapshot", body: { ...makeState(), features: undefined as never } });
    expect(s.features).toEqual({ "activity-feed": false });
  });

  it("session upserts and revives a gone session", () => {
    let s = snap();
    s = fleetReducer(s, { type: "session", view: makeSession({ id: "s2", name: "two" }) });
    s = fleetReducer(s, { type: "session", view: makeSession({ name: "renamed" }) });
    expect(Object.keys(s.sessions).sort()).toEqual(["s1", "s2"]);
    expect(s.sessions.s1!.name).toBe("renamed");
    s = fleetReducer(s, { type: "removed", sessionId: "s1", reason: "done", at: 130 });
    expect(s.gone.s1).toBe("done");
    s = fleetReducer(s, { type: "session", view: makeSession() });
    expect(s.gone.s1).toBeUndefined();
    expect(s.leaving.s1).toBeUndefined();
  });

  it("activity prepends, dedupes and caps at 150", () => {
    let s = snap({ events: [] });
    for (let i = 0; i < EVENT_CAP + 30; i++) {
      s = fleetReducer(s, { type: "activity", event: makeEvent({ id: `e${i}`, t: 1000 + i }) });
    }
    expect(s.events).toHaveLength(EVENT_CAP);
    expect(s.events[0]!.id).toBe(`e${EVENT_CAP + 29}`);
    s = fleetReducer(s, { type: "activity", event: makeEvent({ id: `e${EVENT_CAP + 29}`, t: 1000 }) });
    expect(s.events.filter((e) => e.id === `e${EVENT_CAP + 29}`)).toHaveLength(1);
    // an out-of-order event lands by time
    s = fleetReducer(s, { type: "activity", event: makeEvent({ id: "late", t: 1100 }) });
    expect(s.events.findIndex((e) => e.id === "late")).toBeGreaterThan(0);
  });

  it("removed starts the leave animation, then purge drops the session", () => {
    let s = snap();
    s = fleetReducer(s, { type: "removed", sessionId: "s1", reason: "dropped", at: 150 });
    expect(s.leaving.s1).toBe(150);
    expect(s.sessions.s1).toBeDefined();
    expect(s.clearedToday).toBe(1);
    s = fleetReducer(s, { type: "purge", sessionId: "s1" });
    expect(s.sessions.s1).toBeUndefined();
    expect(s.gone.s1).toBe("dropped");
  });

  it("tick updates KPIs and server time; disconnected flips the phase until the next message", () => {
    let s = snap();
    s = fleetReducer(s, { type: "tick", serverTime: 5000, kpis: makeKpis({ live: 9 }) });
    expect(s.kpis?.live).toBe(9);
    expect(s.serverTime).toBe(5000);
    s = fleetReducer(s, { type: "disconnected", at: 400 });
    expect(s.phase).toBe("disconnected");
    s = fleetReducer(s, { type: "tick", serverTime: 6000, kpis: makeKpis() });
    expect(s.phase).toBe("live");
  });
});
