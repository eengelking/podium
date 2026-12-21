// A project's log for its maintainers (#1433, mockup/podium-memory-notices.html view 5): the words of every kind of line, the alert's line above the table, a log a person who is not a maintainer is
// refused, the Admin pager, and a read again each time the stream's `access-notices` counter moves.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ProjectLogButton, ProjectLogPage } from "./ProjectLog";
import { wordsOf } from "./recordLines";
import { RespondError, type ProjectRecordLine, type ProjectRecordRead } from "./respondApi";

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const AT = new Date(2026, 11, 9, 14, 13).getTime();
const base = { t: AT, groupId: 4, groupName: "platform", personId: 7, personName: "Sam", byId: 9, byName: "Dana" };
const line = (over: Partial<ProjectRecordLine> & { source: ProjectRecordLine["source"] }): ProjectRecordLine => ({ seq: 1, ...base, ...over }) as ProjectRecordLine;
const read = (rows: ProjectRecordLine[], over: Partial<ProjectRecordRead> = {}): ProjectRecordRead => ({ ok: true, serverTime: AT, project: "podium", total: rows.length, page: 1, pageSize: 25, rows, asks: { total: 0, page: 1, pageSize: 25, rows: [] }, ...over });
const api = (r: ProjectRecordRead | (() => Promise<ProjectRecordRead>)) => ({ record: vi.fn(typeof r === "function" ? r : async () => r) });

describe("what one line says", () => {
  it("says a change of membership, and who did it to whom", () => {
    const m = (action: string, over: object = {}) => wordsOf(line({ source: "membership", action, ...over } as never), "podium").what;
    expect(m("person-added")).toBe("Added Sam to the platform group");
    expect(m("person-added", { byId: 7 })).toBe("Added themselves to the platform group");
    expect(m("person-removed")).toBe("Removed Sam from the platform group");
    expect(m("person-removed", { byId: 7 })).toBe("Removed themselves from the platform group");
    expect(m("person-created")).toBe("Created Sam in the platform group");
    expect(m("person-revoked")).toBe("Revoked Sam, who is in the platform group");
    expect(m("person-restored")).toBe("Restored Sam, who is in the platform group");
    expect(m("person-deleted", { personName: null })).toBe("Deleted a person since deleted, who was in the platform group");
    expect(m("group-archived")).toBe("Archived the platform group");
    expect(m("group-unarchived", { groupName: null })).toBe("Unarchived a group");
  });
  it("says a change of access to the project", () => {
    const a = (kind: string, over: object = {}) => wordsOf(line({ source: "access", kind, ...over } as never), "podium").what;
    expect(a("group-assigned")).toBe("Assigned the platform group to podium");
    expect(a("group-removed")).toBe("Removed the platform group from podium");
    expect(a("maintainer-appointed")).toBe("Appointed Sam a maintainer");
    expect(a("maintainer-appointed", { byId: 7 })).toBe("Appointed themselves a maintainer");
    expect(a("maintainer-removed")).toBe("Removed Sam as a maintainer");
  });
  it("says a touch of a project memory by a person or an agent, and never its text", () => {
    const w = (act: string, over: object = {}) => wordsOf(line({ source: "memory", act, memoryId: "project_export-dates", agentName: null, ...over } as never), "podium");
    expect(w("create")).toMatchObject({ who: "Sam", what: "Created a memory" });
    expect(w("create", { memoryName: "deploys" }).what).toBe("Created deploys");
    expect(w("purge").what).toBe("Purged a memory");
    expect(w("change", { memoryName: "deploys", version: 4 })).toMatchObject({ what: "Changed deploys to version 4", outcome: "changed" });
    expect(w("change", { memoryName: "deploys" }).what).toBe("Changed deploys");
    expect(w("delete", { memoryName: "deploys" }).what).toBe("Moved deploys to Recently deleted");
    expect(w("search", { memoryId: null, personName: null, agentName: "build" })).toEqual({ who: "build", what: "Searched podium's memories" });
    expect(w("session-load", { memoryId: null, personName: null }).who).toBe("An agent");
    expect(w("session-load", { memoryId: null }).what).toBe("Was shown podium's memories");
    expect(w("odd", { memoryName: "deploys" }).what).toBe("odd deploys");
    expect(w("open", { memoryId: null }).what).toBe("Opened a memory");
    // What a pin did (#1515), in the one list a memory's History uses too.
    expect(w("pin", { memoryName: "deploys" }).what).toBe("Pinned in chat: deploys");
    expect(w("unpin").what).toBe("Pin removed: a memory");
    expect(w("pin-release").what).toBe("Pin released because the chat was removed: a memory");
    expect(w("pin-assign", { memoryId: null }).what).toBe("Pin assigned to another person: a memory");
  });

  it("says each request's outcome in the board's words, with the agent that acted (#1680, 5b)", () => {
    const req = (over: object) => ({ action: "update", outcome: "approved", sender: "Sam Okafor", fromVersion: 4, toVersion: 5, reason: null, ...over });
    const w = (request: object, over: object = {}) => wordsOf(line({ source: "memory", act: "approval", memoryId: "m", memoryName: "deploys", personName: "Priya Raman", agentName: null, request, ...over } as never), "podium");
    expect(w(req({}))).toMatchObject({ who: "Priya Raman", what: "deploys: Update from version 4, now version 5. Sent by Sam Okafor.", outcome: "approved" });
    expect(w(req({ outcome: "stale", fromVersion: 6, toVersion: 7 }), { act: "out-of-date" }).what).toBe("deploys: Update from version 6, memory at version 7. Sent by Sam Okafor. Noticed when a maintainer opened it.");
    expect(w(req({ outcome: "rejected", action: "remove", sender: "Mara Quist", toVersion: null, reason: "Still used." })).what).toBe("deploys: Remove, from version 4. Sent by Mara Quist. Reason: Still used.");
    expect(w(req({ action: "add", fromVersion: null, toVersion: 1 })).what).toBe("deploys: Add, now version 1. Sent by Sam Okafor.");
    expect(w(req({ outcome: "withdrawn", action: "link", fromVersion: null, toVersion: null }), { memoryName: null }).what).toBe("a memory: Link. Sent by Sam Okafor.");
    expect(w(req({}), { agentName: "docs-bot" }).who).toBe("Priya Raman, by agent docs-bot");
    expect(w(req({ outcome: "sent", action: "add" })).what).toBe("Asked to add deploys");
    expect(w(req({ outcome: "sent" }), { memoryName: null }).what).toBe("Asked to change a memory");
  });
});

describe("a project's log (#1433)", () => {
  const alertRow = (seq: number, active: boolean) => line({ source: "alert", seq, via: "self", gainedAt: AT - 60_000, reads: 1, memories: 2, head: `Dana (an Admin) joined, read 2 memories and left (${seq}).`, rest: "This sequence avoids the normal read notice.", text: "x", active } as never);

  it("draws the sentence of each line as text, with who and when, newest first as the server sends it", async () => {
    render(<ProjectLogPage api={api(read([alertRow(1, true), line({ source: "memory", seq: 2, act: "create", memoryId: "m1", memoryName: "<i>m</i>", agentName: null } as never)]))} projectId={3} rev={0} />);
    const t = await screen.findByRole("table", { name: "Log of podium" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("podium: log");
    expect(within(t).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Outcome", "What", "Who"]);
    expect(within(t).getByText("Created <i>m</i>")).toBeInTheDocument();
    expect(within(t).getAllByRole("row")).toHaveLength(3);
    expect(screen.getByTestId("record-alert-line")).toHaveTextContent("This sequence avoids the normal read notice.");
  });

  it("keeps the quiet record line after 30 days, with an X that hides it in this browser and leaves the table alone", async () => {
    render(<ProjectLogPage api={api(read([alertRow(1, false)]))} projectId={3} rev={0} />);
    await screen.findByRole("table", { name: "Log of podium" });
    expect(screen.queryByTestId("record-alert-line")).toBeNull();
    fireEvent.click(within(screen.getByTestId("record-line")).getByRole("button", { name: /Close notice/ }));
    expect(screen.queryByTestId("record-line")).toBeNull();
    expect(within(screen.getByRole("table", { name: "Log of podium" })).getAllByRole("row")).toHaveLength(2);
  });

  it("says what is empty, and pages with the Admin pager", async () => {
    const empty = api(read([]));
    const r = render(<ProjectLogPage api={empty} projectId={3} rev={0} />);
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    r.unmount();
    const a = api(read([alertRow(1, true)], { total: 60 }));
    render(<ProjectLogPage api={a} projectId={3} rev={0} />);
    await screen.findByRole("table", { name: "Log of podium" });
    expect(screen.getByText("Showing 1 to 25 of 60")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("table", { name: "Log of podium" });
    expect(a.record).toHaveBeenLastCalledWith(3, 2, 25, 1, 50);
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    await screen.findByRole("table", { name: "Log of podium" });
    expect(a.record).toHaveBeenLastCalledWith(3, 1, 50, 1, 50);
  });

  it("tells a person who is not a maintainer so, and says plainly when the server did not answer", async () => {
    const no = api(async () => {
      throw new RespondError(403, { code: "not-a-maintainer" });
    });
    const r = render(<ProjectLogPage api={no} projectId={3} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("You are not a maintainer of this project, so its log is not yours to read.");
    r.unmount();
    const down = api(async () => {
      throw new Error("down");
    });
    const r2 = render(<ProjectLogPage api={down} projectId={3} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("down");
    r2.unmount();
    const odd = api(async () => {
      throw "x";
    });
    render(<ProjectLogPage api={odd} projectId={3} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the server did not answer");
  });

  it("reads again when the stream's counter moves", async () => {
    const a = api(read([]));
    const r = render(<ProjectLogPage api={a} projectId={3} rev={0} />);
    await screen.findByText("Nothing has happened yet");
    r.rerender(<ProjectLogPage api={a} projectId={3} rev={1} />);
    await act(async () => void (await Promise.resolve()));
    expect(a.record).toHaveBeenCalledTimes(2);
  });

  it("drops an answer that came after a newer read began, and one that failed after it", async () => {
    let late: (v: ProjectRecordRead) => void = () => undefined;
    let fail: (e: unknown) => void = () => undefined;
    const slow = { record: vi.fn().mockImplementationOnce(() => new Promise<ProjectRecordRead>((r) => (late = r))).mockImplementationOnce(() => new Promise<ProjectRecordRead>((_, j) => (fail = j))).mockResolvedValue(read([])) };
    const r = render(<ProjectLogPage api={slow} projectId={3} rev={0} />);
    r.rerender(<ProjectLogPage api={slow} projectId={3} rev={1} />);
    r.rerender(<ProjectLogPage api={slow} projectId={3} rev={2} />);
    await act(async () => {
      late(read([alertRow(9, true)], { project: "stale" }));
      fail(new Error("late failure"));
    });
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    expect(screen.queryByText("stale: log")).toBeNull();
    expect(screen.queryByText("late failure")).toBeNull();
  });

  it("has a Project log button that opens the page", () => {
    const open = vi.fn();
    render(<ProjectLogButton onOpen={open} />);
    fireEvent.click(screen.getByRole("button", { name: "Project log" }));
    expect(open).toHaveBeenCalledOnce();
  });
});
