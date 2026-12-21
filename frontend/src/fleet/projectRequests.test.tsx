// The project requests in the console (#1404, mockup/podium-align-project-requests.html): the memory page of a member and of a maintainer, Suggest a change, Submit to a project, the Requests page and its window with the
// diff and the warning, Reject with its required reason, a stale request, an Admin who is not a member (the confirmation, the red notice and the 15 second ping) and one who is, the no-maintainer states and the ask to
// maintain, flags and the hidden state, the lower-right notices, and the empty and error states. Nothing asks on a timer except the Admin's read.
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { ProjectNotices } from "./ProjectNotices";
import { NoticeCorner } from "./components/NoticeCorner";
import { resetNoticeBoard, setListOpen, useNotices } from "./components/noticeStore";
import { diffLines } from "./requestParts";
import { hashOf, viewOf } from "./memoriesView";
import { RespondError, type MemoriesApi, type MemoryDetail, type MemoryOverview, type AskLine, type ProjectNoticeView, type ProjectRecordLine, type ProjectState, type RequestDetail, type RequestList, type RequestRow, type RequestsApi } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Lee Tran", id: 4, admin: false };
const ADMIN_ME: RespondMe = { enabled: true, signedIn: true, name: "Noor Haddad", id: 9, admin: true };
const MEM = "11111111-1111-1111-1111-111111111111";
const REQ = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "garden-api", maintainer: true, personal: 1, shared: 1 }, { id: 5, name: "orchard-site", maintainer: false, personal: 1, shared: 1 }], global: 1, trash: 0 };

const detail = (over: Partial<MemoryDetail["memory"]> = {}, rest: Partial<MemoryDetail> = {}): MemoryDetail => ({
  ok: true,
  memory: {
    id: MEM, kind: "project", project: { id: 5, name: "orchard-site" }, type: "feedback", state: "active", name: "feedback_api-errors", description: "Say what to do", body: "Every error says what went wrong.\nNever return a stack trace.", tags: [],
    pinned: false, version: "v4", createdAt: NOW - 9 * DAY, updatedAt: NOW - DAY, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "Priya Raman", resources: [], references: [], weight: 2, ...over,
  },
  links: [],
  versions: [{ id: "v4", t: NOW - DAY, authorKind: "person", authorName: "Priya Raman", current: true }, { id: "v3", t: NOW - 5 * DAY, authorKind: "person", authorName: "Sam Okafor", current: false }, { id: "v2", t: NOW - 6 * DAY, authorKind: "person", authorName: "Sam Okafor", current: false }, { id: "v1", t: NOW - 9 * DAY, authorKind: "person", authorName: "Sam Okafor", current: false }],
  votes: { mine: null, up: 0, down: 0, count: 0, uses: 0 },
  adminReading: [],
  flags: 0,
  flagsToHide: 3,
  ...rest,
});

const state = (over: Partial<ProjectState> = {}): ProjectState => ({
  ok: true, project: { id: 5, name: "orchard-site" },
  you: { member: true, maintainer: false, actsAsMaintainer: false, admin: false, canAsk: true, canSendRequests: true, canDecide: false },
  maintainers: { count: 2, names: ["Priya Raman", "Sam Okafor"] }, noMaintainer: false, requests: { pending: 3, mine: 1 }, held: 0, ask: { state: "none" }, limits: { flagsToHide: 3 }, ...over,
});
const maintainerState = (over: Partial<ProjectState> = {}): ProjectState => state({ project: { id: 3, name: "garden-api" }, you: { member: true, maintainer: true, actsAsMaintainer: true, admin: false, canAsk: true, canSendRequests: true, canDecide: true }, ...over });

const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  id: REQ, action: "update", projectId: 3, memoryId: MEM, name: "feedback_api-errors", requester: { id: 7, name: "Sam Okafor" }, mine: false, baseVersion: "v3", sourceMemory: null, targetMemory: null, linkKind: null, state: "open", stale: false,
  requestReason: null, decisionReason: null, createdAt: NOW - DAY, decidedAt: null, decidedBy: null, decidedByName: null, outcomeSeen: false, warnings: null,
  requestedByAgentName: null, decidedByAgentName: null, baseVersionNumber: null, currentVersionNumber: null, ...over,
});
const listOf = (rows: RequestRow[], over: Partial<RequestList> = {}): RequestList => ({ ok: true, project: { id: 3, name: "garden-api" }, role: "maintainer", readOnly: false, counts: { pending: 5, decided: 212 }, total: rows.length, page: 1, pageSize: 50, rows, ...over });
const body = { type: "feedback", name: "reference_seed", description: "d", body: "The seed lives at /home/sam/seed.sql.\nLoad it against 192.0.2.17.", tags: [], resources: [] };
const dOf = (r: RequestRow, over: Partial<RequestDetail> = {}): RequestDetail => ({
  ok: true, request: r, project: { id: 3, name: "garden-api" }, proposed: { ...body, body: "Every error says what went wrong.\nReturn a request id.\nNever return a stack trace." },
  deciders: [], base: null, current: { version: "v4", content: { ...body, body: "Every error says what went wrong.\nNever return a stack trace." } }, warnings: [], canDecide: true, readOnly: false, reasons: { approve: null }, ...over,
});

function fakeApi(over: Partial<Record<keyof MemoriesApi, unknown>> = {}): MemoriesApi {
  const ok = (v: unknown) => vi.fn(async () => v);
  return {
    overview: ok(OVERVIEW),
    list: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 50, sort: "changed", rows: [{ id: MEM, kind: "project", projectId: 5, type: "feedback", state: "active", name: "feedback_api-errors", description: "d", tags: [], pinned: false, updatedAt: NOW, lastUsed: null, checkedAt: null, weight: 1, writtenByName: "Priya Raman" }] })),
    listAll: vi.fn(async () => ({ ok: true, total: 1, truncated: false, rows: [{ id: MEM, kind: "project", projectId: 5, type: "feedback", state: "active", name: "feedback_api-errors", description: "d", tags: [], pinned: false, updatedAt: NOW, lastUsed: null, checkedAt: null, weight: 1, writtenByName: "Priya Raman" }] })),
    search: ok({ ok: true, more: false, cursor: null, rows: [] }),
    trash: ok({ ok: true, total: 0, page: 1, pageSize: 50, sort: "trashed", rows: [] }),
    get: ok(detail()),
    version: ok({ ok: true, version: { id: "v1", t: NOW, authorName: "x", name: "n", description: "", body: "b", tags: [] } }),
    edit: ok({ ok: true, id: MEM, version: "v5", changed: true }),
    remove: ok({ ok: true, id: MEM, trashedAt: NOW, endsAt: NOW }),
    restore: ok({ ok: true }),
    checked: ok({ ok: true }),
    pin: ok({ ok: true }),
    move: ok({ ok: true }),
    vote: ok({ ok: true }),
    withdrawVote: ok({ ok: true }),
    log: ok({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] }),
    projects: ok({ projects: [] }),
    flag: ok({ ok: true, state: "flagged" }),
    clearFlags: ok({ ok: true, state: "active" }),
    ...over,
  } as unknown as MemoriesApi;
}

function fakeRequests(over: Partial<Record<keyof RequestsApi, unknown>> = {}): RequestsApi {
  const ok = (v: unknown) => vi.fn(async (..._a: unknown[]) => v);
  return {
    project: ok(state()),
    list: vi.fn(async (_id: number, q: { state?: string } = {}) => (q.state === "decided" ? listOf([row({ id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", state: "approved", decidedAt: NOW - DAY, decidedByName: "Priya Raman", decidedBy: "person:2" })]) : listOf([row()]))),
    get: ok(dOf(row())),
    send: ok({ ok: true, request: row(), warnings: [] }),
    warnings: ok({ ok: true, warnings: [], stale: false }),
    approve: ok({ ok: true, request: row({ state: "approved" }) }),
    reject: ok({ ok: true, request: row({ state: "rejected" }) }),
    withdraw: ok({ ok: true, request: row({ state: "withdrawn" }) }),
    seen: ok({ ok: true }),
    ask: ok({ ok: true, ask: { state: "waiting", askedAt: NOW, waitingFor: "a decision from the maintainers", madeWhenNoMaintainer: false } }),
    withdrawAsk: ok({ ok: true, ask: { state: "ended", askedAt: NOW, endedAt: NOW, howEnded: "withdrawn" } }),
    reading: ok({ ok: true }),
    notices: ok({ ok: true, serverTime: NOW, notices: [] }),
    ...over,
  } as unknown as RequestsApi;
}

const access = () => ({ record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "garden-api", total: 0, page: 1, pageSize: 25, rows: [] as ProjectRecordLine[], asks: { total: 0, page: 1, pageSize: 25, rows: [] as AskLine[] } })) });

function show(hash: string, extra: { api?: MemoriesApi; requests?: RequestsApi; me?: RespondMe; rev?: number } = {}) {
  window.location.hash = hash;
  const api = extra.api ?? fakeApi();
  const requests = extra.requests ?? fakeRequests();
  const ui = (rev: number) => (
    <>
      <MyMemoriesPage me={extra.me ?? ME} brainOn api={api} requests={requests} access={access()} rev={rev} accessRev={0} now={NOW} />
      <Notices />
    </>
  );
  const r = render(ui(extra.rev ?? 0));
  return { api, requests, rerender: (rev: number) => r.rerender(ui(rev)) };
}
/** The project's state is read once the memory has told which project it is, and the live read waits out its throttle, so a test that needs who decides waits for it. */
const projectLoaded = () => act(async () => void (await new Promise((r) => setTimeout(r, 1100))));
/** The lower-right notices, drawn where a test can read them. */
function Notices() {
  return (
    <div data-testid="notices">
      {useNotices().map((n) => (
        <div key={n.key}>
          {n.body}
          {n.actions}
        </div>
      ))}
    </div>
  );
}
const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
/** The words of a table's headings, without the arrow of the one that sorts. */
const heads = (t: HTMLElement) => within(t).getAllByRole("columnheader").map((h) => (h.textContent ?? "").replace(/[↓↑]/g, ""));
const rejection = (status: number, code: string, error: string) => vi.fn(async () => Promise.reject(new RespondError(status, { error, code })));

beforeEach(() => {
  window.location.hash = "";
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
  setListOpen(false);
  vi.useRealTimers();
});

describe("the address of the Requests page", () => {
  it("round-trips a project's requests and a request opened in it", () => {
    for (const v of [{ view: "requests", id: 3 }, { view: "requests", id: 3, request: REQ }] as const) expect(viewOf(hashOf(v))).toEqual(v);
    expect(viewOf("#/me/memories/project/3/requests/%3Cx%3E")).toEqual({ view: "requests", id: 3 });
  });
  it("finds what changed between two texts, line by line", () => {
    expect(diffLines(["a", "b", "c"], ["a", "x", "c"])).toEqual([{ sign: " ", text: "a" }, { sign: "-", text: "b" }, { sign: "+", text: "x" }, { sign: " ", text: "c" }]);
    expect(diffLines([], ["a"])).toEqual([{ sign: "+", text: "a" }]);
  });
});

describe("the page when the Admin's flag arrives late", () => {
  it("reads the overview once the brain is known to be on, though no counter has moved", async () => {
    window.location.hash = "#/me/memories";
    const api = fakeApi();
    const ui = (brainOn: boolean) => <MyMemoriesPage me={ME} brainOn={brainOn} api={api} requests={fakeRequests()} access={access()} rev={0} accessRev={0} now={NOW} />;
    const r = render(ui(false));
    await flush();
    expect(api.overview).not.toHaveBeenCalled();
    r.rerender(ui(true));
    await waitFor(() => expect(api.overview).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("overview-needs")).toBeInTheDocument();
  });
});

describe("a member opens a project memory (sheet 1)", () => {
  it("has Suggest a change, Flag, a vote, the version and who maintains it, and no Edit, Delete or Pin", async () => {
    show(`#/me/memories/memory/${MEM}`);
    expect(await screen.findByRole("button", { name: "Suggest a change…" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Flag…/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Vote up" })).toBeInTheDocument();
    for (const name of ["Edit", "Delete…", "Remove…", "Pin", "Clear flags"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText("Version 4", { selector: ".chip" })).toBeInTheDocument();
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    expect(screen.getByText("Added by").nextSibling).toHaveTextContent("Priya Raman");
    expect(screen.getByText("Members see").nextSibling).toHaveTextContent("The current version");
    expect(screen.getByRole("button", { name: /Copy to my memories/ })).toBeInTheDocument();
  });

  it("offers Update, Remove and Link in a menu, and Escape closes it", async () => {
    show(`#/me/memories/memory/${MEM}`);
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    const menu = screen.getByRole("menu", { name: "Suggest a change" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Update its text…", "Remove it…", "Link it to another memory…"]);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("sends an update from the version it was opened from, with the findings above the buttons and who decides", async () => {
    const requests = fakeRequests({ warnings: vi.fn(async () => ({ ok: true, warnings: [{ kind: "address", value: "192.0.2.17", line: 2, field: "body" }], stale: false })) });
    show(`#/me/memories/memory/${MEM}`, { requests });
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Update its text…" }));
    const dlg = await screen.findByRole("dialog", { name: "Suggest an update" });
    expect(dlg).toHaveTextContent("feedback_api-errors, from version 4");
    expect(within(dlg).getByLabelText("Proposed text")).toHaveValue("Every error says what went wrong.\nNever return a stack trace.");
    fireEvent.change(within(dlg).getByLabelText("Proposed text"), { target: { value: "Every error says what to do. Reach 192.0.2.17" } });
    fireEvent.change(within(dlg).getByLabelText("Why (optional)"), { target: { value: "Support asked." } });
    expect(await within(dlg).findByTestId("request-warning")).toHaveTextContent("This text holds an address.");
    expect(within(dlg).getByTestId("request-warning")).toHaveTextContent("Network address");
    expect(within(dlg).getByTestId("request-warning")).toHaveTextContent("192.0.2.17");
    expect(dlg).toHaveTextContent("Priya Raman and Sam Okafor decide. You are told here and in your session when they do. Version 4 stays as it is until then.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(5, { action: "update", memoryId: MEM, version: "v4", body: "Every error says what to do. Reach 192.0.2.17", reason: "Support asked." }));
    expect(await within(await screen.findByTestId("notices")).findByText(/Priya Raman and Sam Okafor decide it\. feedback_api-errors is unchanged\./)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says when the memory moved under the form: it offers a fresh start and sends nothing from the old version", async () => {
    let got = detail();
    const api = fakeApi({ get: vi.fn(async () => got) });
    const requests = fakeRequests();
    const { rerender } = show(`#/me/memories/memory/${MEM}`, { api, requests });
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Update its text…" }));
    const dlg = await screen.findByRole("dialog", { name: "Suggest an update" });
    got = detail({ version: "v5" }, { versions: [{ id: "v5", t: NOW, authorKind: "person", authorName: "Priya Raman", current: true }, ...detail().versions.map((v) => ({ ...v, current: false }))] });
    rerender(1);
    const behind = await within(dlg).findByTestId("request-behind");
    expect(behind).toHaveTextContent("This memory changed.");
    expect(behind).toHaveTextContent("Your request would be made from version 4");
    const old = within(dlg).getByRole("button", { name: "Send from version 4" });
    expect(old).toHaveAttribute("aria-disabled", "true");
    expect(old).toHaveAccessibleDescription(/Your request would be made from version 4/);
    fireEvent.click(old);
    expect(requests.send).not.toHaveBeenCalled();
    fireEvent.click(within(dlg).getByRole("button", { name: "Start again from version 5" }));
    expect(within(dlg).queryByTestId("request-behind")).toBeNull();
    fireEvent.click(within(dlg).getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(5, expect.objectContaining({ version: "v5" })));
  });

  it("says why a request was not sent, in words that say what to try", async () => {
    const requests = fakeRequests({ send: rejection(422, "secret-found", "the text looks like it holds a secret (aws-key). Remove it and send again.") });
    show(`#/me/memories/memory/${MEM}`, { requests });
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove it…" }));
    const dlg = await screen.findByRole("dialog", { name: "Ask to remove this memory?" });
    fireEvent.click(within(dlg).getByRole("button", { name: "Send request" }));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("The request was not sent. the text looks like it holds a secret");
    expect(requests.send).toHaveBeenCalledWith(5, { action: "remove", memoryId: MEM, version: "v4" });
  });

  it("links to another memory of the project, picked from a search box and not a menu", async () => {
    const api = fakeApi({
      list: vi.fn(async (f: { project?: number }) => ({ ok: true, total: 2, page: 1, pageSize: 100, sort: "changed", rows: [{ id: MEM, kind: "project", projectId: f.project, name: "this one", description: "", state: "active" }, { id: "22222222-2222-2222-2222-222222222222", kind: "project", projectId: f.project, name: "reference_rate-limits", description: "Limits", state: "active" }] })),
    });
    const requests = fakeRequests();
    show(`#/me/memories/memory/${MEM}`, { api, requests });
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Link it to another memory…" }));
    const dlg = await screen.findByRole("dialog", { name: "Link this memory to another" });
    const send = within(dlg).getByRole("button", { name: "Send request" });
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(dlg).toHaveTextContent("Pick a memory first.");
    const box = within(dlg).getByRole("combobox", { name: "The other memory" });
    fireEvent.change(box, { target: { value: "rate" } });
    await waitFor(() => expect(within(dlg).getAllByRole("option")).toHaveLength(1));
    expect(within(dlg).queryByText("this one")).toBeNull();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(within(dlg).getByLabelText(/Replaces/));
    fireEvent.click(send);
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(5, { action: "link", memoryId: MEM, version: "v4", targetMemory: "22222222-2222-2222-2222-222222222222", linkKind: "supersedes" }));
  });
});

describe("flags (sheet 6)", () => {
  it("flags with the reason chosen, says who is told, and does not count a second flag from the same person", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${MEM}`, { api });
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    fireEvent.click(await screen.findByRole("button", { name: /Flag…/ }));
    const dlg = await screen.findByRole("dialog", { name: "Flag this memory?" });
    expect(dlg).toHaveTextContent("Priya Raman and Sam Okafor are told, with your name. It stays visible.");
    fireEvent.click(within(dlg).getByLabelText(/Outdated/));
    fireEvent.click(within(dlg).getByRole("button", { name: "Flag" }));
    await waitFor(() => expect(api.flag).toHaveBeenCalledWith(MEM, "outdated"));
    expect(await within(await screen.findByTestId("notices")).findByText(/Priya Raman and Sam Okafor are told\./)).toBeInTheDocument();
  });

  it("shows a member only how many people flagged it: no underline, no tip, no names", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ state: "flagged" }, { flags: 2, flagsToHide: 3 })) });
    show(`#/me/memories/memory/${MEM}`, { api });
    const badge = await screen.findByTestId("flag-badge");
    expect(badge).toHaveTextContent("2 Flagged");
    expect(within(badge).queryByRole("tooltip", { hidden: true })).toBeNull();
    expect(screen.queryByText(/Mara Quist/)).toBeNull();
  });

  it("shows a maintainer who flagged it and when, on hover and on focus, and Escape closes it: names and times, no reasons", async () => {
    const api = fakeApi({
      get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 2, flagsToHide: 3, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW - DAY }, { personId: 9, person: "Mara Quist", at: NOW }] })),
    });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    const tip = await screen.findByText("2 Flagged");
    const box = screen.getByRole("tooltip", { hidden: true });
    expect(box).toHaveTextContent(/^Flagged by 2 people\. Lee Tran, [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M\. Mara Quist, [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M$/);
    expect(box).not.toBeVisible();
    fireEvent.focus(tip.closest(".tip")!);
    expect(box).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(box).not.toBeVisible();
    fireEvent.blur(tip.closest(".tip")!);
    fireEvent.mouseEnter(tip.closest(".tip")!);
    expect(box).toBeVisible();
  });

  it("shows a maintainer why it was flagged: a row for each flag with who, when and the reason as text, and the reason cut in the tip (#1586)", async () => {
    const long = "y".repeat(200);
    const api = fakeApi({
      get: vi.fn(async () =>
        detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 4, flagsToHide: 5, flaggedBy: [
          { personId: 8, person: "Lee Tran", at: NOW - DAY, reason: "wrong" },
          { personId: 9, person: "Mara Quist", at: NOW, reason: long },
          { personId: 6, person: "Dana Whitlock", at: NOW, reason: null },
          { personId: 5, person: "Kai Moreno", at: NOW, reason: "<i>unsafe</i>" },
        ] }),
      ),
    });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    const section = await screen.findByRole("region", { name: "Why it was flagged" });
    expect(within(section).getByText("Maintainers read this. Members see only the count. Clearing the flags keeps each one in the project log.")).toBeInTheDocument();
    const rows = within(section).getAllByRole("listitem");
    expect(rows).toHaveLength(4);
    expect(rows[0]).toHaveTextContent(/^Lee Tran[A-Z][a-z]{2} \d+, \d+:\d\d [AP]MWrong$/);
    expect(rows[1]).toHaveTextContent(long);
    expect(within(rows[2]).getByText("No reason given.")).toHaveClass("hint");
    expect(rows[3]).toHaveTextContent("<i>unsafe</i>");
    expect(rows[3].querySelector("p i")).toBeNull();
    const box = screen.getByRole("tooltip", { hidden: true });
    expect(box.textContent).toContain(`${"y".repeat(160)}…`);
    expect(box.textContent).not.toContain("y".repeat(161));
    expect(box).toHaveTextContent(/Lee Tran, [A-Z][a-z]{2} \d+, \d+:\d\d [AP]M: Wrong\./);
    expect(box).toHaveTextContent("Dana Whitlock");
    expect(box).toHaveTextContent("No reason given.");
    expect(box.textContent?.endsWith(" Open the memory for the full reason.")).toBe(true);
  });

  it("shows the owner of a personal memory why it was flagged, and says an Admin who reads it tells them (#1586)", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 1, flaggedBy: [{ personId: 8, person: "Your agent main", at: NOW, reason: "It still says to call /orders, which now answers 410." }] })) });
    show(`#/me/memories/memory/${MEM}`, { api });
    const section = await screen.findByRole("region", { name: "Why it was flagged" });
    expect(within(section).getByText("Only you read this. An Admin who is not a member of a project can read it too, and you are told when one does.")).toBeInTheDocument();
    expect(section).toHaveTextContent("It still says to call /orders, which now answers 410.");
  });

  it("shows a member no Why it was flagged section, only the count (#1586)", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ state: "flagged" }, { flags: 2, flagsToHide: 3 })) });
    show(`#/me/memories/memory/${MEM}`, { api });
    await screen.findByTestId("flag-badge");
    expect(screen.queryByRole("region", { name: "Why it was flagged" })).toBeNull();
  });

  it("shows a maintainer the hidden state at the Admin's limit: who is held back, and Clear flags after a confirmation", async () => {
    const api = fakeApi({
      get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 3, flagsToHide: 3, canClearFlags: true, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW }, { personId: 9, person: "Mara Quist", at: NOW }, { personId: 6, person: "Dana Whitlock", at: NOW }] })),
    });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    const bar = await screen.findByTestId("hidden-bar");
    expect(bar).toHaveTextContent("Hidden from members and agents. 3 different people flagged it.");
    expect(bar).not.toHaveTextContent(/Wrong|Outdated|Unsafe/);
    expect(bar).toHaveTextContent("It stays hidden until you clear the flags. Clearing them does not change the memory.");
    expect(screen.getByTestId("flag-badge")).toHaveTextContent("Hidden, 3 Flagged");
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove…" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear flags" }));
    const dlg = await screen.findByRole("dialog", { name: "Clear the flags on feedback_api-errors?" });
    expect(api.clearFlags).not.toHaveBeenCalled();
    const go = within(dlg).getByRole("button", { name: "Clear the flags" });
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "Short" } });
    expect(dlg).toHaveTextContent("5 characters, 5 more needed (10 to 500)");
    fireEvent.click(go);
    expect(api.clearFlags).not.toHaveBeenCalled();
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "The key was fixed in build.yml." } });
    fireEvent.click(go);
    await waitFor(() => expect(api.clearFlags).toHaveBeenCalledWith(MEM, "The key was fixed in build.yml."));
  });

  it("does not call a memory hidden below the limit, and says how many different people the flag dialog counts", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 2, flagsToHide: 3 })) });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    expect(await screen.findByTestId("flag-badge")).toHaveTextContent("2 Flagged");
    expect(screen.queryByTestId("hidden-bar")).toBeNull();
    cleanup();
    show(`#/me/memories/memory/${MEM}`, { requests: fakeRequests({ project: vi.fn(async () => state({ limits: { flagsToHide: 4 } })) }) });
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    fireEvent.click(await screen.findByRole("button", { name: /Flag…/ }));
    expect(await screen.findByRole("dialog", { name: "Flag this memory?" })).toHaveTextContent("When 4 different people have flagged it, members and agents no longer get it until a maintainer clears the flags.");
  });

  it("tells a member, under the list, that something is held for review, with a count and no name", async () => {
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => state({ held: 1 })) }) });
    expect(await screen.findByTestId("held-line")).toHaveTextContent("1 memory is held for review by the maintainers and is not shown here.");
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => state({ held: 4 })) }) });
    expect(await screen.findByTestId("held-line")).toHaveTextContent("4 memories are held for review");
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => state({ held: 0 })) }) });
    await flush();
    expect(screen.queryByTestId("held-line")).toBeNull();
  });
});

describe("submit a personal memory to a project (sheet 2)", () => {
  const own = detail({ kind: "personal", project: null, body: "The seed is at /home/sam/garden/seed.sql.\nLoad it against 192.0.2.17." });
  /** A Global memory is sent to a project picked in the dialog (a memory of a project is shared with Share…). */
  const pickGarden = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Submit to a project…" }));
    const first = await screen.findByRole("dialog", { name: "Submit to a project" });
    const box = within(first).getByRole("combobox", { name: "Project" });
    fireEvent.change(box, { target: { value: "gar" } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    return screen.findByRole("dialog", { name: "Submit to garden-api" });
  };
  const found = [{ kind: "address", value: "192.0.2.17", line: 2, field: "body" }, { kind: "path", value: "/home/sam/garden/seed.sql", line: 1, field: "body" }];

  it("lists the address and the path above the buttons, blocks nothing, and sends a copy that names the version", async () => {
    const requests = fakeRequests({ warnings: vi.fn(async () => ({ ok: true, warnings: found, stale: false })) });
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => own) }), requests });
    const dlg = await pickGarden();
    expect(dlg).toHaveTextContent("A copy of this memory goes to garden-api's maintainers as a request to add it. Your memory stays as it is and stays yours.");
    expect(within(dlg).getByTestId("submit-copy")).toHaveTextContent("Load it against 192.0.2.17.");
    const warn = await within(dlg).findByTestId("request-warning");
    expect(warn).toHaveTextContent("This text holds an address and a path.");
    expect(warn).toHaveTextContent("Network address192.0.2.17line 2");
    expect(warn).toHaveTextContent("Home folder path/home/sam/garden/seed.sql");
    expect(warn).toHaveTextContent("Nothing is blocked.");
    expect(requests.warnings).toHaveBeenCalledWith(3, { action: "add", sourceMemory: MEM, version: "v4" });
    fireEvent.change(within(dlg).getByLabelText("Why (optional)"), { target: { value: "Everyone resets it by hand." } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Submit a copy" }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(3, { action: "add", sourceMemory: MEM, version: "v4", reason: "Everyone resets it by hand." }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledTimes(1));
  });

  it("says nothing was found when nothing was", async () => {
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => own) }) });
    const dlg = await pickGarden();
    expect(await within(dlg).findByText("No network address or home folder path found.")).toBeInTheDocument();
    expect(within(dlg).queryByTestId("request-warning")).toBeNull();
  });

  it("asks a Global memory for the project in a search box of the projects the person belongs to, and sends nothing until one is picked", async () => {
    const requests = fakeRequests();
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: null })) }), requests });
    fireEvent.click(await screen.findByRole("button", { name: "Submit to a project…" }));
    const dlg = await screen.findByRole("dialog", { name: "Submit to a project" });
    const go = within(dlg).getByRole("button", { name: "Submit a copy" });
    expect(go).toHaveAttribute("aria-disabled", "true");
    expect(dlg).toHaveTextContent("Pick a project first.");
    fireEvent.click(go);
    expect(requests.send).not.toHaveBeenCalled();
    const box = within(dlg).getByRole("combobox", { name: "Project" });
    fireEvent.change(box, { target: { value: "gar" } });
    const options = within(dlg).getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("garden-api");
    expect(options[0]).toHaveTextContent("You are a member");
    expect(within(dlg).queryByText("orchard-site")).toBeNull();
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Submit to garden-api" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Submit a copy" }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(3, { action: "add", sourceMemory: MEM, version: "v4" }));
  });

  it("closes the project list with Escape before it closes the window", async () => {
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: null })) }) });
    fireEvent.click(await screen.findByRole("button", { name: "Submit to a project…" }));
    const dlg = await screen.findByRole("dialog", { name: "Submit to a project" });
    const box = within(dlg).getByRole("combobox", { name: "Project" });
    fireEvent.click(box);
    expect(box).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("dialog", { name: "Submit to a project" })).toBeInTheDocument();
  });
});

describe("a maintainer's Requests page (sheet 3)", () => {
  it("lists the pending requests with a fixed table: who sent them, the kind, the version, a stale one and a finding in words", async () => {
    const rows = [
      row({ requestedByAgentName: "orchard-1", name: "project_checkout-retry-policy-for-payment-provider-timeouts" }),
      row({ id: "cccccccc-cccc-cccc-cccc-cccccccccccc", name: "reference_staging-database-seed", action: "add", baseVersion: null, requester: { id: 8, name: "Lee Tran" }, warnings: { address: 1, path: 1 } }),
      row({ id: "dddddddd-dddd-dddd-dddd-dddddddddddd", name: "feedback_old-deploy-checklist", action: "remove", stale: true, requester: { id: 9, name: "Mara Quist" }, baseVersionNumber: 2 }),
    ];
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list: vi.fn(async () => listOf(rows)) }) });
    const table = await screen.findByTestId("requests-table");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Requests to garden-api");
    expect(screen.getByRole("button", { name: "Pending 5" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Decided 212" })).toHaveAttribute("aria-pressed", "false");
    expect(heads(table)).toEqual(["Memory", "From", "Kind", "Made from", "Sent", "State"]);
    expect(within(table).getByText("Sam Okafor, by agent orchard-1")).toBeInTheDocument();
    const add = within(table).getByText("reference_staging-database-seed").closest("tr")!;
    expect(add).toHaveTextContent("AddNew");
    expect(within(table).getAllByText("Current")).toHaveLength(1);
    expect(add).toHaveTextContent("Pending");
    expect(add).toHaveTextContent("Address, path");
    const stale = within(table).getByText("feedback_old-deploy-checklist").closest("tr")!;
    expect(stale).toHaveTextContent("Version 2");
    expect(stale).toHaveTextContent("Out of date");
    // The Admin pager is always drawn, from the first row, and starts at 50 a page (patterns.html, Paging).
    expect(screen.getByText("Showing 1 to 3 of 3")).toBeInTheDocument();
    expect(document.getElementById("rq-pager-size")).toHaveValue("50");
  });

  it("asks the server for the Decided tab, the search words and a column's sort, and pages a list longer than 25", async () => {
    const requests = fakeRequests({
      list: vi.fn(async (_id: number, q: { state?: string } = {}) => (q.state === "decided" ? listOf([row({ state: "approved", decidedAt: NOW, decidedByName: "Sam Okafor", decidedBy: "person:7", decidedByAgentName: "docs-bot" })], { total: 212, pageSize: 50, counts: { pending: 5, decided: 212 } }) : listOf([row()]))),
    });
    show("#/me/memories/project/3/requests", { requests });
    await screen.findByTestId("requests-table");
    fireEvent.click(screen.getByRole("button", { name: "Decided 212" }));
    const table = await screen.findByText("Sam Okafor, by agent docs-bot");
    expect(table.closest("table")).toHaveAttribute("data-tab", "decided");
    expect(heads(table.closest("table")!)).toEqual(["Memory", "From", "Kind", "Result", "Decided by", "Decided"]);
    expect(within(table.closest("table")!).getByText("Approved")).toBeInTheDocument();
    expect(requests.list).toHaveBeenLastCalledWith(3, expect.objectContaining({ state: "decided", sort: "decided", dir: "desc", page: 1, pageSize: 50 }));
    expect(screen.getByText("Showing 1 to 50 of 212")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 5")).toBeInTheDocument();
    fireEvent.click(within(table.closest("table")!).getByRole("button", { name: "Kind" }));
    await waitFor(() => expect(requests.list).toHaveBeenLastCalledWith(3, expect.objectContaining({ sort: "kind", dir: "asc" })));
    expect(screen.getByRole("columnheader", { name: "Kind" })).toHaveAttribute("aria-sort", "ascending");
    fireEvent.change(screen.getByLabelText("Search requests"), { target: { value: "retry" } });
    await waitFor(() => expect(requests.list).toHaveBeenLastCalledWith(3, expect.objectContaining({ q: "retry", page: 1 })));
  });

  it("says why a list is empty and what to do, for each tab and for a search", async () => {
    const empty = fakeRequests({ list: vi.fn(async (_i: number, q: { state?: string; q?: string } = {}) => listOf([], { counts: { pending: 0, decided: 0 } })) });
    show("#/me/memories/project/3/requests", { requests: empty });
    expect(await screen.findByText("No requests are waiting.")).toBeInTheDocument();
    expect(screen.getByText("A member sends one from a project memory's page, with Suggest a change.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Decided 0" }));
    expect(await screen.findByText("No request has been decided yet.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search requests"), { target: { value: "retry" } });
    expect(await screen.findByText('No request matches "retry".')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await waitFor(() => expect(screen.queryByText('No request matches "retry".')).toBeNull());
  });

  it("opens a request with its diff and warns again before Approve, in the same words, and approves from the version it was made from", async () => {
    const r = row({ id: REQ, action: "add", name: "reference_staging-database-seed", baseVersion: null, requestReason: "Everyone resets the seed by hand today.", sourceMemory: MEM, requester: { id: 8, name: "Lee Tran" }, warnings: { address: 1, path: 1 } });
    const requests = fakeRequests({
      list: vi.fn(async () => listOf([r])),
      get: vi.fn(async () => dOf(r, { proposed: body, base: null, current: null, warnings: [{ kind: "address", value: "192.0.2.17", line: 2, field: "body" }, { kind: "path", value: "/home/sam/seed.sql", line: 1, field: "body" }] })),
    });
    show("#/me/memories/project/3/requests", { requests });
    fireEvent.click(await screen.findByRole("button", { name: "reference_staging-database-seed" }));
    const dlg = await screen.findByRole("dialog", { name: "Request to add reference_staging-database-seed" });
    expect(window.location.hash).toBe(`#/me/memories/project/3/requests/${REQ}`);
    expect(dlg).toHaveTextContent("From Lee Tran");
    expect(dlg).toHaveTextContent("made from nothing (a new memory)");
    expect(dlg).toHaveTextContent("Everyone resets the seed by hand today.");
    const diff = within(dlg).getByTestId("request-diff");
    expect(within(diff).getAllByText(/Added:/)).toHaveLength(2);
    expect(diff).toHaveTextContent("The seed lives at /home/sam/seed.sql.");
    const warn = within(dlg).getByTestId("request-warning");
    expect(warn).toHaveTextContent("The proposed text holds an address and a path.");
    expect(warn).toHaveTextContent("Every member and their agents will read it.");
    expect(warn).toHaveTextContent("Nothing is blocked.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(requests.approve).toHaveBeenCalledWith(REQ, undefined));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent("Request approved. Members see the new version of reference_staging-database-seed. Lee Tran is told."));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(window.location.hash).toBe("#/me/memories/project/3/requests");
  });

  it("shows an update as the lines that differ, a remove as every line struck, and a link as the two memories", async () => {
    const upd = row({ name: "feedback_api-errors" });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(upd)) }) });
    let dlg = await screen.findByRole("dialog", { name: "Request to update feedback_api-errors" });
    const lines = within(within(dlg).getByTestId("request-diff")).getAllByText(/.+/, { selector: "span:last-child" }).map((s) => s.textContent);
    expect(lines.join("|")).toContain("Added: Return a request id.");
    cleanup();
    const rem = row({ action: "remove" });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(rem, { proposed: null })) }) });
    dlg = await screen.findByRole("dialog", { name: "Request to remove feedback_api-errors" });
    expect(within(within(dlg).getByTestId("request-diff")).getAllByText(/Removed:/)).toHaveLength(2);
    cleanup();
    const lnk = row({ action: "link", linkKind: "related", targetMemory: "22222222-2222-2222-2222-222222222222", name: "feedback_api-errors" });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(lnk, { proposed: null })) }) });
    dlg = await screen.findByRole("dialog", { name: "Request to link feedback_api-errors" });
    expect(within(dlg).getByTestId("request-link")).toHaveTextContent("The other memory relates to feedback_api-errors, both of them current versions.");
    expect(within(dlg).getByRole("link", { name: "The other memory" })).toHaveAttribute("href", "#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    expect(within(dlg).queryByTestId("request-diff")).toBeNull();
  });
});

describe("reject needs a reason of 10 to 200 characters (Q8)", () => {
  async function open(requests = fakeRequests()) {
    show(`#/me/memories/project/3/requests/${REQ}`, { requests });
    fireEvent.click(await screen.findByRole("button", { name: "Reject…" }));
    return { requests, dlg: await screen.findByRole("dialog", { name: "Reject this request?" }) };
  }

  it("keeps Reject off under 10 characters, with a live count, an error that says why, and no call", async () => {
    const { requests, dlg } = await open();
    const reject = within(dlg).getByRole("button", { name: "Reject request" });
    expect(reject).toHaveAttribute("aria-disabled", "true");
    expect(dlg).toHaveTextContent("0 characters, 10 more needed (10 to 200)");
    expect(within(dlg).queryByRole("alert")).toBeNull();
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "N/A" } });
    expect(dlg).toHaveTextContent("3 characters, 7 more needed (10 to 200)");
    expect(within(dlg).getByRole("alert")).toHaveTextContent("Say why in at least 10 characters. Sam Okafor reads it.");
    expect(within(dlg).getByLabelText("Reason (required)")).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(reject);
    expect(requests.reject).not.toHaveBeenCalled();
  });

  it("turns on at 10 characters, caps the box at 200 and sends the reason", async () => {
    const { requests, dlg } = await open();
    const box = within(dlg).getByLabelText("Reason (required)");
    expect(box).toHaveAttribute("maxlength", "200");
    fireEvent.change(box, { target: { value: "Take the address and the path out, then send it again." } });
    expect(dlg).toHaveTextContent("54 characters (10 to 200)");
    expect(within(dlg).queryByRole("alert")).toBeNull();
    const reject = within(dlg).getByRole("button", { name: "Reject request" });
    expect(reject).not.toHaveAttribute("aria-disabled");
    expect(reject).not.toHaveClass("bad");
    fireEvent.click(reject);
    await waitFor(() => expect(requests.reject).toHaveBeenCalledWith(REQ, "Take the address and the path out, then send it again."));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent(/Request rejected\. Sam Okafor is told, and reads your reason\. .+ is not touched\./));
  });

  it("counts the characters of what was typed, not the spaces around it", async () => {
    const { dlg } = await open();
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "          ab          " } });
    expect(dlg).toHaveTextContent("2 characters, 8 more needed");
  });
});

describe("a request out of date (sheet 3d)", () => {
  const stale = row({ stale: true, action: "remove", baseVersionNumber: 2, currentVersionNumber: 3, requester: { id: 9, name: "Mara Quist" } });
  const requests = () => fakeRequests({ get: vi.fn(async () => dOf(stale, { proposed: null, canDecide: true, reasons: { approve: "out-of-date" } })) });

  it("turns Approve off with the reason beside it, keeps Reject, and says what to do", async () => {
    const r = requests();
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: r });
    const dlg = await screen.findByRole("dialog", { name: "Request to remove feedback_api-errors" });
    const stale0 = within(dlg).getByTestId("request-stale");
    expect(stale0).toHaveTextContent("This request is out of date.");
    expect(stale0).toHaveTextContent("It was made from version 2, and the memory is now version 3.");
    expect(stale0).toHaveTextContent("A request from an old version cannot be approved, because you would be deciding on text Mara Quist never saw.");
    const approve = within(dlg).getByRole("button", { name: "Approve" });
    expect(approve).toHaveAttribute("aria-disabled", "true");
    expect(approve).toHaveAccessibleDescription("Off: the memory moved to version 3.");
    fireEvent.click(approve);
    expect(r.approve).not.toHaveBeenCalled();
    expect(within(dlg).getByRole("button", { name: "Reject…" })).not.toHaveAttribute("aria-disabled");
  });

  it("shows what a stale remove asked for against the version it was made from, and compares that with the current one when the server sends the text", async () => {
    const was = { ...body, body: "Run the smoke test.\nPost the version." };
    const now = { ...body, body: "Run the smoke test.\nPost the version in the release channel." };
    const r = fakeRequests({ get: vi.fn(async () => dOf(stale, { proposed: null, base: was, current: { version: "v3", content: now }, reasons: { approve: "out-of-date" } })) });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: r });
    const dlg = await screen.findByRole("dialog", { name: "Request to remove feedback_api-errors" });
    expect(within(dlg).getByText("What it asked for, against the version it was made from")).toBeInTheDocument();
    expect(within(within(dlg).getByTestId("request-diff")).getAllByText(/Removed:/)).toHaveLength(2);
    const compare = within(dlg).getByRole("button", { name: "Compare with the current version" });
    expect(compare).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(compare);
    expect(compare).toHaveAttribute("aria-expanded", "true");
    const diffs = within(dlg).getAllByTestId("request-diff");
    expect(diffs).toHaveLength(2);
    expect(within(diffs[1]!).getByText(/Post the version in the release channel\./)).toBeInTheDocument();
  });

  it("offers the comparison for a stale link too, and for no request the server sent no text for", async () => {
    const lnk = row({ stale: true, action: "link", linkKind: "related", targetMemory: "22222222-2222-2222-2222-222222222222" });
    const was = { ...body, body: "old" };
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(lnk, { proposed: null, base: was, reasons: { approve: "out-of-date" } })) }) });
    const dlg = await screen.findByRole("dialog", { name: "Request to link feedback_api-errors" });
    expect(within(dlg).getByRole("button", { name: "Compare with the current version" })).toBeInTheDocument();
    cleanup();
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(stale, { proposed: null, base: null, reasons: { approve: "out-of-date" } })) }) });
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Compare with the current version" })).toBeNull();
  });

  it("says a request went out of date while the page was open, in words that say what to try", async () => {
    const r = fakeRequests({
      get: vi.fn(async () => dOf(row())),
      approve: rejection(409, "stale-request", "This request is out of date"),
    });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: r });
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not approved. This request is out of date. The memory changed after it was sent. Reject it, and the sender can send it again.");
  });

  it("says a request that is gone is not found, and the same for one that cannot be read", async () => {
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: rejection(404, "not-found", "No such request") }) });
    expect(await screen.findByText("That request is not found. It may have been decided or removed. Reload the list.")).toBeInTheDocument();
  });
});

describe("who can decide a request (sheet 4a)", () => {
  it("lists the person and each agent that may or may not decide, with the reason", async () => {
    const r = row({ requestedByAgentName: "orchard-1" });
    const deciders = [
      { personId: 4, person: "Priya Raman", agent: null, may: true, why: "" },
      { personId: 4, person: "Priya Raman", agent: "laptop-1", may: false, why: "agent permission is off" },
      { personId: 7, person: "Sam Okafor", agent: null, may: true, why: "sent this request, which a person may decide" },
      { personId: 7, person: "Sam Okafor", agent: "build-box", may: true, why: "" },
      { personId: 7, person: "Sam Okafor", agent: "old-mac", may: false, why: "the reporter is set to Read" },
      { personId: 9, person: "Noor Haddad", agent: null, may: false, why: "an Admin who is not a member reads only" },
      // Another person with the same name: "(you)" follows the id, never the name.
      { personId: 12, person: "Priya Raman", agent: null, may: true, why: "" },
    ];
    show(`#/me/memories/project/3/requests/${REQ}`, { me: { ...ME, name: "Priya Raman" }, requests: fakeRequests({ get: vi.fn(async () => dOf(r, { deciders })) }) });
    const panel = await screen.findByTestId("deciders");
    const rows = within(panel).getAllByRole("listitem");
    expect(rows).toHaveLength(7);
    expect(rows[6]).toHaveTextContent("Priya Raman");
    expect(rows[6]).not.toHaveTextContent("(you)");
    expect(rows[0]).toHaveTextContent("Priya Raman (you)");
    expect(rows[0]).toHaveTextContent("A person. Decides in the console.");
    expect(rows[0]).toHaveTextContent("May decide");
    expect(rows[1]).toHaveTextContent("Priya Raman's agent on laptop-1");
    expect(rows[1]).toHaveTextContent("Cannot decide: agent permission is off.");
    expect(rows[1]).not.toHaveTextContent("May decide");
    expect(rows[2]).toHaveTextContent("Sam Okafor");
    expect(rows[2]).not.toHaveTextContent("(you)");
    expect(rows[2]).toHaveTextContent("sent this request, which a person may decide");
    expect(rows[3]).toHaveTextContent("Sam Okafor's agent on build-box");
    expect(rows[3]).toHaveTextContent("May decide");
    expect(rows[3]).toHaveTextContent("An approval is logged with the agent and Sam Okafor.");
    expect(rows[4]).toHaveTextContent("Cannot decide: the reporter is set to Read.");
    expect(rows[5]).toHaveTextContent("Cannot decide: an Admin who is not a member reads only.");
    expect(within(panel).queryByText(/token|secret|certificate/i)).toBeNull();
  });

  it("is not drawn when the request is decided, or the server lists nobody", async () => {
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: fakeRequests({ get: vi.fn(async () => dOf(row({ state: "approved", decidedAt: NOW }), { deciders: [] })) }) });
    await screen.findByRole("dialog");
    expect(screen.queryByTestId("deciders")).toBeNull();
  });
});

describe("a member's own requests (sheet 1d)", () => {
  const mine = [
    row({ id: "e1", mine: true, name: "feedback_api-errors", baseVersionNumber: 4 }),
    row({ id: "e2", mine: true, name: "reference_rate-limits", stale: true, baseVersionNumber: 6, currentVersionNumber: 7 }),
    row({ id: "e3", mine: true, name: "feedback_old-deploy-checklist", action: "remove", state: "rejected", decidedAt: NOW - DAY, decidedByName: "Sam Okafor", decidedBy: "person:7", decisionReason: "Still used by the runbook." }),
  ];
  const requests = () => fakeRequests({ list: vi.fn(async () => listOf(mine, { role: "member", total: 3 })) });

  it("shows each with where it stands, the version note for a stale one and what to do, and nothing to decide", async () => {
    const r = requests();
    show("#/me/memories/project/3/requests", { requests: r });
    const list = await screen.findByTestId("my-requests");
    // A member has no tabs, so what they sent is asked for in every state: a decided one must not vanish from their list.
    await waitFor(() => expect(r.list).toHaveBeenLastCalledWith(3, expect.objectContaining({ state: "all" })));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Your requests to garden-api");
    // One pager under the list, and no hand-written count over it.
    expect(screen.getAllByText("Showing 1 to 3 of 3")).toHaveLength(1);
    expect(document.getElementById("rq-mine-pager-size")).toHaveValue("50");
    const [a, b, c] = within(list).getAllByRole("listitem");
    expect(a).toHaveTextContent("Waiting for a maintainer");
    expect(b).toHaveTextContent("Out of date");
    expect(b).toHaveTextContent("A maintainer can reject it but not approve it.");
    expect(within(b!).getByRole("link", { name: "Send again from version 7" })).toHaveAttribute("href", `#/me/memories/memory/${MEM}`);
    expect(c).toHaveTextContent("Rejected");
    expect(c).toHaveTextContent("Reason: Still used by the runbook.");
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pending/ })).toBeNull();
  });

  it("pages a longer list: Next asks the server for the next page, and an empty list has no count and no pager", async () => {
    const many = Array.from({ length: 50 }, (_, i) => row({ id: `f${i}`, mine: true, name: `memory_${i}` }));
    const list = vi.fn(async (_id: number, q: { page?: number } = {}) => listOf(many, { role: "member", total: 60, page: q.page ?? 1, pageSize: 50 }));
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list }) });
    await screen.findByTestId("my-requests");
    expect(screen.getByText("Showing 1 to 50 of 60")).toBeInTheDocument();
    fireEvent.click(document.getElementById("rq-mine-pager-next")!);
    await waitFor(() => expect(list).toHaveBeenLastCalledWith(3, expect.objectContaining({ page: 2, pageSize: 50 })));
    cleanup();
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list: vi.fn(async () => listOf([], { role: "member" })) }) });
    await screen.findByText("You have not sent a request to garden-api.");
    expect(screen.queryByText(/Showing 0 to 0/)).toBeNull();
    expect(document.getElementById("rq-mine-pager-size")).toBeNull();
  });

  it("withdraws one that waits", async () => {
    const r = requests();
    show("#/me/memories/project/3/requests", { requests: r });
    fireEvent.click(await screen.findByRole("button", { name: "Withdraw the request for feedback_api-errors" }));
    await waitFor(() => expect(r.withdraw).toHaveBeenCalledWith("e1"));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent("Withdrawn. Nothing was changed."));
  });

  it("says a member who has sent nothing has sent nothing, and what to do", async () => {
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list: vi.fn(async () => listOf([], { role: "member" })) }) });
    expect(await screen.findByText("You have not sent a request to garden-api.")).toBeInTheDocument();
  });

  it("opens their own request from a notice, and closes the notice of its outcome for good", async () => {
    const decided = row({ id: REQ, mine: true, state: "rejected", decisionReason: "Take the address out.", decidedByName: "Sam Okafor", decidedBy: "person:7", decidedAt: NOW });
    const r = fakeRequests({ list: vi.fn(async () => listOf([decided], { role: "member" })), get: vi.fn(async () => dOf(decided, { canDecide: false, proposed: null })) });
    show(`#/me/memories/project/3/requests/${REQ}`, { requests: r });
    const dlg = await screen.findByRole("dialog", { name: "Request to update feedback_api-errors" });
    expect(dlg).toHaveTextContent("Reason: Take the address out.");
    expect(within(dlg).queryByRole("button", { name: "Approve" })).toBeNull();
    await waitFor(() => expect(r.seen).toHaveBeenCalledWith(REQ));
  });
});

describe("an Admin opens a project's requests (sheet 8)", () => {
  const reader = (over: Partial<RequestList> = {}) => listOf([row()], { role: "reader", readOnly: true, ...over });

  it("asks first when the Admin is not a member, naming who is told, and reads nothing before the yes", async () => {
    const list = vi.fn(async (_id: number, q: { confirm?: boolean } = {}) => (q.confirm ? reader() : Promise.reject(new RespondError(409, { code: "confirm", project: { id: 3, name: "garden-api" }, error: "Its maintainers, Priya Raman and Sam Okafor, are told while you read, and a line stays in the project's record, and opening one request also tells the member who sent it. Send the request again with confirm=1 once you have said yes." }))));
    show("#/me/memories/project/3/requests", { me: ADMIN_ME, requests: fakeRequests({ list }), api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    const dlg = await screen.findByRole("alertdialog", { name: "Read garden-api's requests?" });
    // The server's whole sentence, to its last words, and none of its instruction to the caller.
    expect(dlg).toHaveTextContent("Its maintainers, Priya Raman and Sam Okafor, are told while you read, and a line stays in the project's record, and opening one request also tells the member who sent it.");
    expect(dlg).not.toHaveTextContent("confirm=1");
    const see = within(dlg).getByTestId("read-confirm-see");
    expect(see).toHaveTextContent("A red notice while you read: Noor Haddad, an Admin, is reading garden-api's requests. A record line stays afterward, with no request text.");
    // The Admin read dialog of Admin > Memories, with its footer order: Cancel, then the primary button.
    const foot = within(dlg).getAllByRole("button").filter((b) => ["Cancel", "Read the requests"].includes(b.textContent ?? ""));
    expect(foot.map((b) => b.textContent)).toEqual(["Cancel", "Read the requests"]);
    expect(foot[0]).toHaveFocus();
    expect(see).toHaveTextContent("podium-reporter shows them: Noor Haddad, an Admin, is reading garden-api's requests. The agent never gets this message.");
    expect(see).toHaveTextContent("They see it the next time they open the console or start a session.");
    expect(screen.queryByTestId("requests-table")).toBeNull();
    expect(list).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dlg).getByTestId("read-confirm-yes"));
    await screen.findByTestId("requests-table");
    expect(list).toHaveBeenLastCalledWith(3, expect.objectContaining({ confirm: true }));
  });

  it("shows the red notice while reading, pings the server every 15 seconds, turns Approve and Reject off with the reason, and stops when the page is left", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const requests = fakeRequests({ list: vi.fn(async () => reader()), get: vi.fn(async () => dOf(row(), { canDecide: false, readOnly: true, reasons: { approve: "not-a-member" } })) });
    show(`#/me/memories/project/3/requests/${REQ}`, { me: ADMIN_ME, requests, api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    await act(async () => void (await Promise.resolve()));
    const banner = await screen.findByTestId("read-banner");
    expect(banner).toHaveTextContent("Reading garden-api's requests as an Admin who is not a member. You cannot decide them.");
    expect(banner).toHaveTextContent("Its maintainers are told while you read, in the console and in their session, and a line stays in the project's record.");
    expect(within(banner).getByRole("button", { name: "Stop reading" })).toBeInTheDocument();
    const dlg = await screen.findByRole("dialog", { name: "Request to update feedback_api-errors" });
    expect(within(dlg).getByRole("button", { name: "Approve" })).toHaveAttribute("aria-disabled", "true");
    expect(within(dlg).getByRole("button", { name: "Reject…" })).toHaveAttribute("aria-disabled", "true");
    expect(dlg).toHaveTextContent("Off: you are not a member of garden-api, so you cannot add or update its memories. A maintainer decides.");
    expect(requests.reading).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(15_000));
    expect(requests.reading).toHaveBeenCalledTimes(1);
    // A request's window is open, so the ping names it: the member who sent it keeps seeing that it is being read.
    expect(requests.reading).toHaveBeenCalledWith(3, REQ);
    await act(async () => void vi.advanceTimersByTime(30_000));
    expect(requests.reading).toHaveBeenCalledTimes(3);
    fireEvent.click(within(banner).getByRole("button", { name: "Stop reading" }));
    expect(window.location.hash).toBe("#/admin/projects");
    cleanup();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(requests.reading).toHaveBeenCalledTimes(3);
  });

  it("pings without a request while no window is open, and names the request once one is", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const requests = fakeRequests({ list: vi.fn(async () => reader({ rows: [row({ requestReason: null })] })), get: vi.fn(async () => dOf(row({ requestReason: null }), { canDecide: false, readOnly: true, reasons: { approve: "not-a-member" } })) });
    show("#/me/memories/project/3/requests", { me: ADMIN_ME, requests, api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    await act(async () => void (await Promise.resolve()));
    await screen.findByTestId("read-banner");
    await act(async () => void vi.advanceTimersByTime(15_000));
    expect(requests.reading).toHaveBeenLastCalledWith(3, undefined);
    // A row of such a request has no reason: it is drawn without one, and its window has no Why line.
    act(() => void (window.location.hash = `#/me/memories/project/3/requests/${REQ}`));
    const dlg = await screen.findByRole("dialog", { name: "Request to update feedback_api-errors" });
    expect(within(dlg).queryByText("Why")).toBeNull();
    expect(dlg).not.toHaveTextContent("null");
    await act(async () => void vi.advanceTimersByTime(15_000));
    expect(requests.reading).toHaveBeenLastCalledWith(3, REQ);
  });

  it("says in words that a read of a request could not be recorded and so was not made, when the window's read is refused with 503", async () => {
    const requests = fakeRequests({ list: vi.fn(async () => reader()), get: rejection(503, "not-recorded", "This read cannot be recorded, so it was not made.") });
    show(`#/me/memories/project/3/requests/${REQ}`, { me: ADMIN_ME, requests, api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    const dlg = await screen.findByRole("dialog");
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("This read cannot be recorded, so it was not made. Try again in a moment.");
    expect(within(dlg).queryByRole("button", { name: "Approve" })).toBeNull();
  });

  it("cancels the confirmation without reading", async () => {
    const list = vi.fn(async () => Promise.reject(new RespondError(409, { code: "confirm", project: { id: 3, name: "garden-api" }, error: "Send the request again with confirm=1 once you have said yes." })));
    show("#/me/memories/project/3/requests", { me: ADMIN_ME, requests: fakeRequests({ list }), api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    expect(await screen.findByRole("alertdialog", { name: "Read garden-api's requests?" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(list).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe("#/admin/projects");
  });

  it("gives an Admin who is a member the maintainer's page: no confirmation, no red notice, Approve on, and a quiet line that says it is logged", async () => {
    const list = vi.fn(async () => listOf([row()], { role: "maintainer" }));
    show(`#/me/memories/project/3/requests/${REQ}`, { me: { ...ADMIN_ME }, requests: fakeRequests({ list }) });
    const dlg = await screen.findByRole("dialog");
    expect(screen.queryByTestId("read-banner")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(dlg).getByRole("button", { name: "Approve" })).not.toHaveAttribute("aria-disabled");
    expect(screen.getByRole("note")).toHaveTextContent("You act as a maintainer, because you are a member. Each decision is a line in the Admin log.");
    expect(list).toHaveBeenCalledWith(3, expect.objectContaining({ confirm: false }));
  });
});

describe("a project with no maintainer, and asking to maintain (sheet 7)", () => {
  const none = (over: Partial<ProjectState> = {}) => state({ noMaintainer: true, maintainers: { count: 0, names: [] }, ...over });

  it("tells a member, in plain words, that requests wait and can still be sent", async () => {
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => none()) }) });
    const bar = await screen.findByTestId("no-maintainer");
    expect(bar).toHaveTextContent("This project has no maintainer. Requests wait until an Admin appoints one. You can still send them. Notices about this project go to its members and to the Admins.");
  });

  it("tells an Admin how many wait and how to appoint one", async () => {
    show("#/me/memories/project/5", { me: { ...ADMIN_ME }, requests: fakeRequests({ project: vi.fn(async () => none({ you: { ...state().you, admin: true }, requests: { pending: 3 } })) }) });
    const bar = await screen.findByTestId("no-maintainer");
    expect(bar).toHaveTextContent("No maintainer. 3 requests wait until you appoint one. Notices about this project go to its members and the other Admins.");
    expect(within(bar).getByRole("link", { name: "Appoint a maintainer" })).toHaveAttribute("href", "#/admin/projects");
  });

  it("asks, then says Withdraw ask with when and what it waits for, and withdraws", async () => {
    const requests = fakeRequests({
      project: vi.fn(async () => none()),
      ask: vi.fn(async () => ({ ok: true, ask: { state: "waiting", askedAt: NOW, waitingFor: "a maintainer", madeWhenNoMaintainer: true } })),
    });
    show("#/me/memories/project/5", { requests });
    const ask = await screen.findByRole("button", { name: "Ask to maintain" });
    expect(ask).toHaveAccessibleDescription("Tells the Admins you want to maintain this project.");
    expect(ask).not.toHaveClass("sm");
    fireEvent.click(ask);
    await waitFor(() => expect(requests.ask).toHaveBeenCalledWith(5));
    const withdraw = await screen.findByRole("button", { name: "Withdraw ask" });
    expect(screen.getByText(/Asked on .*\. Waiting for a maintainer/)).toBeInTheDocument();
    // Said in the lower-right card, not as a sentence on the page (#1683).
    expect(screen.getByTestId("notices")).toHaveTextContent("Asked.");
    fireEvent.click(withdraw);
    await waitFor(() => expect(requests.withdrawAsk).toHaveBeenCalledWith(5));
    expect(await screen.findByRole("button", { name: "Ask to maintain" })).toBeInTheDocument();
  });

  it("offers a small, secondary ask where there are maintainers, and says it waits for a decision from them", async () => {
    const requests = fakeRequests({ project: vi.fn(async () => state({ ask: { state: "waiting", askedAt: NOW, waitingFor: "a decision from the maintainers", madeWhenNoMaintainer: false } })) });
    show("#/me/memories/project/5", { requests });
    expect(await screen.findByText(/Waiting for a decision from the maintainers/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Withdraw ask" })).toHaveClass("sm");
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests() });
    const ask = await screen.findByRole("button", { name: "Ask to maintain" });
    expect(ask).toHaveClass("sm");
    expect(ask).toHaveAccessibleDescription("Ask to maintain tells the maintainers and the Admins you want to maintain this project.");
  });

  it("offers no ask to a maintainer, and says why an ask failed", async () => {
    show("#/me/memories/project/3", { requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    await screen.findByTestId("requests-link");
    expect(screen.queryByRole("button", { name: "Ask to maintain" })).toBeNull();
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests({ ask: rejection(403, "not-a-member", "You are not a member of this project.") }) });
    fireEvent.click(await screen.findByRole("button", { name: "Ask to maintain" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not asked. You are not a member of this project.");
  });

  it("leads to the Requests page with the count: all that wait for a maintainer, the member's own for a member", async () => {
    show("#/me/memories/project/3", { requests: fakeRequests({ project: vi.fn(async () => maintainerState({ requests: { pending: 5 } })) }) });
    const link = await screen.findByTestId("requests-link");
    expect(link).toHaveTextContent("Requests5");
    expect(link).toHaveAttribute("href", "#/me/memories/project/3/requests");
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => state({ requests: { pending: 9, mine: 2 } })) }) });
    expect(await screen.findByTestId("requests-link")).toHaveTextContent("Your requests2");
  });
});

describe("the project log's ask table (sheet 7d)", () => {
  const ask = (id: number, over: Partial<AskLine> = {}): AskLine => ({ id, personId: 8, person: "Lee Tran", askedAt: NOW - id * DAY, endedAt: null, outcome: "asked", madeWhenNoMaintainer: true, ...over });
  const memoryLine: ProjectRecordLine = { source: "memory", seq: 9, t: NOW, act: "approval", memoryId: MEM, personId: 2, personName: "Priya Raman", agentName: null };
  const record = (asks: AskLine[], total = asks.length) =>
    vi.fn(async (...a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "garden-api", total: 1, page: 1, pageSize: 25, rows: [memoryLine], asks: { total, page: Number(a[3] ?? 1), pageSize: Number(a[4] ?? 25), rows: asks } }));
  const open = (accessApi: { record: ReturnType<typeof record> }) => {
    window.location.hash = "#/me/memories/project/3/log";
    render(<MyMemoriesPage me={ME} brainOn api={fakeApi()} requests={fakeRequests()} access={accessApi} rev={0} accessRev={0} now={NOW} />);
  };

  it("lists each ask in a table of its own with the outcome as a pill, and leaves the memory log's own columns as they are", async () => {
    const asks = [
      ask(1, { outcome: "appointed", endedAt: NOW }),
      ask(2, { outcome: "other-appointed", person: "Mara Quist", endedAt: NOW - DAY }),
      ask(3, { outcome: "withdrawn", person: "Priya Raman", endedAt: NOW - 2 * DAY }),
      ask(4, { outcome: "asked" }),
    ];
    open({ record: record(asks) });
    const table = await screen.findByTestId("project-asks");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Asked", "Outcome", "Who", "What happened"]);
    const lines = within(table).getAllByRole("row").slice(1);
    expect(lines[0]).toHaveTextContent("Appointed");
    expect(lines[0]).toHaveTextContent("Lee Tran was appointed a maintainer.");
    expect(lines[1]).toHaveTextContent("Another person appointed");
    expect(lines[1]).toHaveTextContent("Mara Quist");
    expect(lines[1]).toHaveTextContent("Another person was appointed a maintainer.");
    expect(lines[2]).toHaveTextContent("Withdrawn");
    expect(lines[2]).toHaveTextContent("Withdrawn by the person who made it.");
    expect(lines[3]).toHaveTextContent("Asked");
    expect(lines[3]).toHaveTextContent("Asked to maintain. It waits for a maintainer to be appointed.");
    const log = screen.getByTestId("project-log");
    expect(within(log).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Who", "What happened"]);
    expect(within(log).getByText(/Approved a change to the memory/)).toBeInTheDocument();
  });

  it("is not there when nobody has asked, and pages its own rows apart from the memory log's", async () => {
    open({ record: record([]) });
    await screen.findByTestId("project-log");
    expect(screen.queryByTestId("project-asks")).toBeNull();
    cleanup();
    const rec = record([ask(1), ask(2)], 60);
    open({ record: rec });
    await screen.findByTestId("project-asks");
    expect(rec).toHaveBeenCalledWith(3, 1, 25, 1, 50);
    expect(screen.getByText("Showing 1 to 50 of 60")).toBeInTheDocument();
    fireEvent.click(document.getElementById("project-asks-pager-next")!);
    await waitFor(() => expect(rec).toHaveBeenLastCalledWith(3, 1, 25, 2, 50));
  });

  it("draws its pager from the first row, and fixes its columns like the other tables of the log", async () => {
    open({ record: record([ask(1)]) });
    const table = await screen.findByTestId("project-asks");
    expect(within(table.closest(".mm-tbox") as HTMLElement).getByText("Showing 1 to 1 of 1")).toBeInTheDocument();
    expect(document.getElementById("project-asks-pager-size")).toHaveValue("50");
    expect(table).toHaveClass("mm-fixed");
    expect(table.querySelector("colgroup")).not.toBeNull();
  });
});

describe("the lower-right notices of requests, flags and asks (sheets 2b, 5a, 6e and 7)", () => {
  const notice = (over: Partial<ProjectNoticeView> = {}): ProjectNoticeView => ({
    id: "n1", at: NOW, kind: "request-approved", severity: "info", projectId: 3, project: "garden-api", head: "Your request was approved.", rest: "Priya Raman approved your update to feedback_api-errors. It is version 5 now.",
    text: "x", link: { label: "Open the request", page: "request", projectId: 3, requestId: REQ }, requestId: REQ, ...over,
  });
  const page = (api: RequestsApi, rev = 0) => (
    <>
      <ProjectNotices api={api} on rev={rev} />
      <NoticeCorner />
    </>
  );
  const list = () => {
    act(() => setListOpen(true));
    return within(screen.getByRole("dialog"));
  };

  it("draws the server's words as text in the severity it chose, with a link to the request, the project or the memory", async () => {
    const api = fakeRequests({
      notices: vi.fn(async () => ({
        ok: true, serverTime: NOW,
        notices: [
          notice(),
          notice({ id: "n2", kind: "request-stale", severity: "warning", head: "Your request is out of date.", rest: "reference_rate-limits changed after you sent it. A maintainer can only reject it.", link: { label: "Send it again", page: "request", projectId: 3, requestId: "r2" } }),
          notice({ id: "n3", kind: "ask-sent", head: "Asked.", rest: "The Admins are told that you want to maintain orchard-site.", link: { label: "Open the project", page: "project", projectId: 5 } }),
          notice({ id: "n4", kind: "hidden", severity: "warning", head: "reference_ci-cache-keys in garden-api is hidden.", rest: "3 different people flagged it.", link: { label: "Review it", page: "memory", projectId: 3, memoryId: MEM } }),
          notice({ id: "n5", kind: "ask-admin", head: "<b>Lee Tran</b> asked to maintain orchard-site.", rest: "It has no maintainer, and 3 requests wait.", link: { label: "Appoint a maintainer", page: "project", projectId: 5 } }),
          notice({ id: "n6", kind: "offer-new", head: "Priya offered you a memory.", rest: "It waits in your Inbox for 30 days.", link: { label: "Open the Inbox", page: "offer", projectId: 3, offerId: "aaaaaaaa-1111-1111-1111-111111111111" } }),
          notice({ id: "n7", kind: "offer-new", head: "Dana offered you a memory.", rest: "It waits.", link: { label: "Open it", page: "offer", projectId: 3 } }),
        ],
      })),
    });
    render(page(api));
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))));
    const l = list();
    expect(l.getAllByTestId("project-notice").map((n) => n.getAttribute("data-severity")).sort()).toEqual(["info", "info", "info", "info", "info", "warn", "warn"]);
    expect(l.getByRole("link", { name: "Open the request" })).toHaveAttribute("href", `#/me/memories/project/3/requests/${REQ}`);
    expect(l.getByRole("link", { name: "Send it again" })).toHaveAttribute("href", "#/me/memories/project/3/requests/r2");
    expect(l.getByRole("link", { name: "Open the project" })).toHaveAttribute("href", "#/me/memories/project/5");
    expect(l.getByRole("link", { name: "Review it" })).toHaveAttribute("href", `#/me/memories/memory/${MEM}`);
    expect(l.getByRole("link", { name: "Open the Inbox" })).toHaveAttribute("href", "#/me/memories/inbox/aaaaaaaa-1111-1111-1111-111111111111");
    expect(l.getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/inbox");
    expect(l.getByRole("link", { name: "Appoint a maintainer" })).toHaveAttribute("href", "#/admin/projects");
    expect(l.getByText("<b>Lee Tran</b> asked to maintain orchard-site.")).toBeInTheDocument();
  });

  it.each(["request-new", "offer-new", "ask-admin"])("keeps a %s notice, whose link leads to something to decide, in the list after its X, which dismisses nothing (#1683)", async (kind) => {
    const api = fakeRequests({ notices: vi.fn(async () => ({ ok: true, serverTime: NOW, notices: [notice({ kind, head: "Sam sent a request to garden-api.", rest: "Update a memory." })] })) });
    render(page(api));
    await act(async () => void (await new Promise((x) => setTimeout(x, 10))));
    fireEvent.click(within(screen.getByRole("region", { name: "Notices" })).getByRole("button", { name: "Close notice: Sam sent a request to garden-api (stays in the list)" }));
    expect(screen.queryByRole("region", { name: "Notices" })).toBeNull();
    expect(list().getByText("Sam sent a request to garden-api.")).toBeInTheDocument();
    expect(localStorage.getItem("podium.sessionreads.dismissed")).toBeNull();
  });

  it("hides one with its X in this browser only: nothing is sent, and it stays hidden when the page reads again", async () => {
    const api = fakeRequests({ notices: vi.fn(async () => ({ ok: true, serverTime: NOW, notices: [notice()] })) });
    const r = render(page(api, 0));
    await act(async () => void (await new Promise((x) => setTimeout(x, 10))));
    fireEvent.click(list().getByRole("button", { name: "Close notice: Your request was approved" }));
    expect(list().queryByText(/Your request was approved/)).toBeNull();
    for (const call of ["seen", "ask", "withdraw", "approve", "reject", "send"] as const) expect(api[call]).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem("podium.sessionreads.dismissed")!)).toEqual(["project-notice|n1"]);
    r.rerender(page(api, 1));
    await act(async () => void (await new Promise((x) => setTimeout(x, 10))));
    expect(api.notices).toHaveBeenCalledTimes(2);
    expect(list().queryByText(/Your request was approved/)).toBeNull();
  });

  it("reads nothing while the person is not signed in, and keeps what it held when a read fails", async () => {
    const api = fakeRequests();
    render(
      <>
        <ProjectNotices api={api} on={false} rev={0} />
        <NoticeCorner />
      </>,
    );
    await flush();
    expect(api.notices).not.toHaveBeenCalled();
    cleanup();
    let first = true;
    const flaky = fakeRequests({ notices: vi.fn(async () => (first ? ((first = false), { ok: true, serverTime: NOW, notices: [notice()] }) : Promise.reject(new Error("down")))) });
    const r = render(page(flaky, 0));
    await flush();
    r.rerender(page(flaky, 1));
    await flush();
    expect(list().getByText(/Your request was approved/)).toBeInTheDocument();
  });
});

describe("errors say what went wrong and what to try", () => {
  it("says a person who is not a member cannot see the requests, with the route's own words", async () => {
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list: rejection(403, "not-a-member", "You are not a member of this project, so you cannot read or send its requests. An Admin adds you to one of its groups.") }) });
    expect(await screen.findByRole("alert")).toHaveTextContent("You are not a member of this project, so you cannot read or send its requests. An Admin adds you to one of its groups.");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("keeps the page's one h1 on every state of the Requests page", async () => {
    for (const requests of [fakeRequests(), fakeRequests({ list: vi.fn(async () => listOf([], { role: "member" })) }), fakeRequests({ list: rejection(500, "x", "boom") })]) {
      show("#/me/memories/project/3/requests", { requests });
      await flush();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      cleanup();
    }
  });
});

/** axe over a piece of the page; jsdom has no layout, so the rules that need one are off (the real-browser pass covers contrast). */
async function axeViolations(root: Element): Promise<string[]> {
  const r = await axe.run(root as axe.ElementContext, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    rules: { "color-contrast": { enabled: false }, "target-size": { enabled: false }, region: { enabled: false }, "scrollable-region-focusable": { enabled: false } },
  });
  return r.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

describe("accessibility of the project requests", () => {
  it("has no axe violation on the memory page of a member and of a maintainer, with a dialog open", async () => {
    show(`#/me/memories/memory/${MEM}`);
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    expect(await axeViolations(document.body)).toEqual([]);
    fireEvent.click(await screen.findByRole("button", { name: /Flag…/ }));
    await screen.findByRole("dialog", { name: "Flag this memory?" });
    expect(await axeViolations(document.body)).toEqual([]);
    cleanup();
    const api = fakeApi({ get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 3, flagsToHide: 3, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW }] })) });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    await screen.findByTestId("hidden-bar");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("has none on the Requests page, its window, the Reject dialog, the member's list and the Admin's confirmation", async () => {
    show("#/me/memories/project/3/requests");
    await screen.findByTestId("requests-table");
    expect(await axeViolations(document.body)).toEqual([]);
    cleanup();
    show(`#/me/memories/project/3/requests/${REQ}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reject…" }));
    await screen.findByRole("dialog", { name: "Reject this request?" });
    fireEvent.change(screen.getByLabelText("Reason (required)"), { target: { value: "N/A" } });
    expect(await axeViolations(document.body)).toEqual([]);
    cleanup();
    show("#/me/memories/project/3/requests", { requests: fakeRequests({ list: vi.fn(async () => listOf([row({ mine: true }), row({ id: "e2", mine: true, stale: true })], { role: "member" })) }) });
    await screen.findByTestId("my-requests");
    expect(await axeViolations(document.body)).toEqual([]);
    cleanup();
    const list = vi.fn(async () => Promise.reject(new RespondError(409, { code: "confirm", project: { id: 3, name: "garden-api" }, error: "Its maintainers are told." })));
    show("#/me/memories/project/3/requests", { me: ADMIN_ME, requests: fakeRequests({ list }), api: fakeApi({ overview: vi.fn(async () => ({ ...OVERVIEW, projects: [] })) }) });
    await screen.findByRole("alertdialog");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("has none on the forms: Suggest an update, Remove, Link and Submit to a project", async () => {
    show(`#/me/memories/memory/${MEM}`);
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    for (const [item, title] of [["Update its text…", "Suggest an update"], ["Remove it…", "Ask to remove this memory?"], ["Link it to another memory…", "Link this memory to another"]] as const) {
      fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
      fireEvent.click(screen.getByRole("menuitem", { name: item }));
      await screen.findByRole("dialog", { name: title });
      expect(await axeViolations(document.body), title).toEqual([]);
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }
    cleanup();
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: null })) }) });
    fireEvent.click(await screen.findByRole("button", { name: "Submit to a project…" }));
    await screen.findByRole("dialog", { name: "Submit to a project" });
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("has none on the log with its ask table", async () => {
    const asks = { total: 1, page: 1, pageSize: 25, rows: [{ id: 1, personId: 8, person: "Lee Tran", askedAt: NOW, endedAt: null, outcome: "asked" as const, madeWhenNoMaintainer: true }] };
    const accessApi = { record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "garden-api", total: 0, page: 1, pageSize: 25, rows: [] as ProjectRecordLine[], asks })) };
    window.location.hash = "#/me/memories/project/3/log";
    render(<MyMemoriesPage me={ME} brainOn api={fakeApi()} requests={fakeRequests()} access={accessApi} rev={0} accessRev={0} now={NOW} />);
    await screen.findByTestId("project-asks");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it("moves through the Suggest menu with the arrow keys, Home and End, and gives the focus back to its button on Escape", async () => {
    show(`#/me/memories/memory/${MEM}`);
    const trigger = await screen.findByRole("button", { name: "Suggest a change…" });
    fireEvent.click(trigger);
    const items = screen.getAllByRole("menuitem");
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(items[1]).toHaveFocus();
    fireEvent.keyDown(items[1]!, { key: "End" });
    expect(items[2]).toHaveFocus();
    fireEvent.keyDown(items[2]!, { key: "ArrowDown" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
    expect(items[2]).toHaveFocus();
    fireEvent.keyDown(items[2]!, { key: "Home" });
    expect(items[0]).toHaveFocus();
    fireEvent.keyDown(items[0]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("puts the focus back on the button that opened a dialog when Escape closes it", async () => {
    show(`#/me/memories/memory/${MEM}`);
    const flag = await screen.findByRole("button", { name: /Flag…/ });
    flag.focus();
    fireEvent.click(flag);
    await screen.findByRole("dialog", { name: "Flag this memory?" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(flag).toHaveFocus();
    cleanup();
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" } }, { flags: 1, flagsToHide: 3, canClearFlags: true })) }), requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    const clear = await screen.findByRole("button", { name: "Clear flags" });
    clear.focus();
    fireEvent.click(clear);
    await screen.findByRole("dialog", { name: "Clear the flags on feedback_api-errors?" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(clear).toHaveFocus();
  });

  it("names the Pending and Decided switch and says which is on, and the flag tip is a tab stop that describes its box", async () => {
    show("#/me/memories/project/3/requests");
    const group = await screen.findByRole("group", { name: "Show requests" });
    expect(within(group).getByRole("button", { name: "Pending 5" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "Decided 212" })).toHaveAttribute("aria-pressed", "false");
    cleanup();
    const api = fakeApi({ get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 1, flagsToHide: 3, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW }] })) });
    show(`#/me/memories/memory/${MEM}`, { api, requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });
    const trigger = (await screen.findByText("1 Flagged")).closest(".tip")!;
    expect(trigger).toHaveAttribute("tabindex", "0");
    expect(trigger.getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip", { hidden: true }).id);
  });
});

describe("the standards check's findings on the project requests", () => {
  const maintained = () => ({ api: fakeApi({ get: vi.fn(async () => detail({ project: { id: 3, name: "garden-api" }, state: "flagged" }, { flags: 1, flagsToHide: 3, flaggedBy: [{ personId: 8, person: "Lee Tran", at: NOW }] })) }), requests: fakeRequests({ project: vi.fn(async () => maintainerState()) }) });

  it("says Remove, not Delete, in a maintainer's confirmation to remove a project memory, and still sends the version seen", async () => {
    const m = maintained();
    show(`#/me/memories/memory/${MEM}`, m);
    fireEvent.click(await screen.findByRole("button", { name: "Remove…" }));
    const dlg = await screen.findByRole("alertdialog", { name: "Remove feedback_api-errors?" });
    expect(within(dlg).queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(within(dlg).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(m.api.remove).toHaveBeenCalledWith(MEM, "v4"));
    cleanup();
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: { id: 3, name: "garden-api" } })) }) });
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    expect(await screen.findByRole("alertdialog", { name: "Delete feedback_api-errors?" })).toBeInTheDocument();
  });

  it("says what is true under the maintainer's buttons: who flagged it is in the flag count's tip and in the Project log", async () => {
    show(`#/me/memories/memory/${MEM}`, maintained());
    // F2 (#1675): the maintainer's flagged page follows the board; the extra sentence below the buttons is gone.
    expect(await screen.findByRole("button", { name: "Remove…" })).toBeInTheDocument();
    expect(screen.queryByText("The people who flagged it are in the flag count's tip and the Project log.")).toBeNull();
    expect(screen.queryByText(/Point at the flag count/)).toBeNull();
  });

  it("draws the flag badge with the X shape of the board, and not the warning triangle", async () => {
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ state: "flagged" }, { flags: 2, flagsToHide: 3 })) }) });
    const badge = await screen.findByTestId("flag-badge");
    expect(badge.querySelector("svg path")?.getAttribute("d")).toBe("M4 4l8 8M12 4l-8 8");
  });

  it("gives the Requests button a name that says what the count counts", async () => {
    show("#/me/memories/project/3", { requests: fakeRequests({ project: vi.fn(async () => maintainerState({ requests: { pending: 5 } })) }) });
    const link = await screen.findByRole("link", { name: "Requests, 5 waiting" });
    expect(link).toHaveTextContent("Requests5");
    cleanup();
    show("#/me/memories/project/5", { requests: fakeRequests({ project: vi.fn(async () => state({ requests: { pending: 9, mine: 2 } })) }) });
    expect(await screen.findByRole("link", { name: "Your requests, 2" })).toHaveTextContent("Your requests2");
  });

  it("ties the reason a button is off to the button: Send from an old version, an empty or too long text, Pick a memory, Pick a project", async () => {
    // Send request in the update form: why it is off is a visible line.
    show(`#/me/memories/memory/${MEM}`);
    await screen.findByRole("heading", { level: 1, name: "feedback_api-errors" });
    await projectLoaded();
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Update its text…" }));
    let dlg = await screen.findByRole("dialog", { name: "Suggest an update" });
    const text = within(dlg).getByLabelText("Proposed text");
    const send = within(dlg).getByRole("button", { name: "Send request" });
    expect(send).not.toHaveAttribute("aria-disabled");
    fireEvent.change(text, { target: { value: "   " } });
    expect(send).toHaveAttribute("aria-disabled", "true");
    expect(send).toHaveAccessibleDescription("Off: there is no text to send.");
    fireEvent.change(text, { target: { value: "x".repeat(10_001) } });
    expect(send).toHaveAccessibleDescription("Off: the proposed text is over 10,000 characters.");
    cleanup();
    // Link: Pick a memory first.
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ list: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, sort: "changed", rows: [] })) }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suggest a change…" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Link it to another memory…" }));
    dlg = await screen.findByRole("dialog", { name: "Link this memory to another" });
    expect(within(dlg).getByRole("button", { name: "Send request" })).toHaveAccessibleDescription("Pick a memory first.");
    cleanup();
    // Submit to a project, from a Global memory: Pick a project first.
    show(`#/me/memories/memory/${MEM}`, { api: fakeApi({ get: vi.fn(async () => detail({ kind: "personal", project: null })) }) });
    fireEvent.click(await screen.findByRole("button", { name: "Submit to a project…" }));
    dlg = await screen.findByRole("dialog", { name: "Submit to a project" });
    expect(within(dlg).getByRole("button", { name: "Submit a copy" })).toHaveAccessibleDescription("Pick a project first.");
  });
});
