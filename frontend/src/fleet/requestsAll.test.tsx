// The Requests page across projects (#1680, mockup/podium-align-my-memories.html section 18), the request window's log and out of date words, and the logs' tables: what is read, drawn and linked.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogOutcome } from "./ProjectLog";
import { requestLogWhat } from "./RequestsPage";
import { RequestsAllPage } from "./RequestsAllPage";
import { MyMemoriesPage } from "./MyMemories";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { viewOf, hashOf } from "./memoriesView";
import { requestsApi, RespondError, type MaintainedRequests, type MemoriesApi, type MemoryOverview, type RequestDetail, type RequestLogRow, type RequestsApi } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = new Date(2026, 11, 10, 12, 0).getTime();
const REQ = "aaaaaaaa-1111-2222-3333-444444444444";
const MEM = "bbbbbbbb-1111-2222-3333-444444444444";

const row = (over: Partial<MaintainedRequests["rows"][number]> = {}): MaintainedRequests["rows"][number] => ({
  id: REQ, action: "update", projectId: 3, projectName: "podium", memoryId: MEM, name: "feedback_api-errors", requester: { id: 7, name: "Sam Okafor" }, mine: false, baseVersion: "v4", sourceMemory: null, targetMemory: null, linkKind: null,
  state: "open", stale: false, requestReason: null, decisionReason: null, createdAt: NOW, decidedAt: null, decidedBy: null, decidedByName: null, outcomeSeen: false, warnings: null,
  requestedByAgentName: null, decidedByAgentName: null, baseVersionNumber: 4, currentVersionNumber: 4, ...over,
});
const page = (rows: MaintainedRequests["rows"], over: Partial<MaintainedRequests> = {}): MaintainedRequests => ({ ok: true, projects: [{ id: 3, name: "podium" }], total: rows.length, page: 1, pageSize: 50, counts: { pending: rows.length, decided: 3 }, rows, ...over });
const content = { type: "feedback", name: "reference_seed", description: "d", body: "one", tags: [], resources: [] };
const detail = (over: Partial<RequestDetail> = {}): RequestDetail => ({ ok: true, request: row(), project: { id: 3, name: "garden-api" }, proposed: content, base: null, current: { version: "v4", content }, warnings: [], canDecide: true, readOnly: false, reasons: { approve: null }, deciders: [], ...over });

function fake(over: Partial<Record<keyof RequestsApi, unknown>> = {}): RequestsApi {
  return {
    maintained: vi.fn(async () => page([row(), row({ id: "r2", name: null, projectName: "garden-api", action: "remove", stale: true, warnings: { address: 1, path: 1 } })])),
    get: vi.fn(async () => detail()),
    approve: vi.fn(async () => ({ ok: true })),
    reject: vi.fn(async () => ({ ok: true })),
    seen: vi.fn(async () => ({ ok: true })),
    ...over,
  } as unknown as RequestsApi;
}

/** The lower-right notices, drawn where a test can read them. */
function Notices() {
  return (
    <div data-testid="notices">
      {useNotices().map((n) => (
        <div key={n.key}>{n.body}</div>
      ))}
    </div>
  );
}

afterEach(() => {
  cleanup();
  resetNoticeBoard();
  window.location.hash = "";
});

describe("the address of the page", () => {
  it("is its own, with the request in its window", () => {
    expect(viewOf("#/me/memories/requests")).toEqual({ view: "requestsAll" });
    expect(viewOf(`#/me/memories/requests/${REQ}`)).toEqual({ view: "requestsAll", request: REQ });
    expect(hashOf({ view: "requestsAll", request: REQ })).toBe(`#/me/memories/requests/${REQ}`);
    expect(hashOf({ view: "requestsAll" })).toBe("#/me/memories/requests");
  });
});

describe("Requests across projects", () => {
  it("lists each request with its project under the memory's name, newest first, with no sorting and no pager for a short list", async () => {
    const api = fake();
    render(<RequestsAllPage api={api} meId={4} rev={0} />);
    const table = await screen.findByRole("table", { name: "Pending requests, newest first" });
    expect(api.maintained).toHaveBeenCalledWith({ state: "pending", q: "", sort: "sent", dir: "desc", page: 1, pageSize: 50 });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Memory", "From", "Kind", "Made from", "Sent", "State"]);
    expect(within(table).queryByRole("button", { name: "Memory" })).toBeNull();
    const [first, second] = within(table).getAllByRole("row").slice(1);
    expect(first).toHaveTextContent("feedback_api-errorspodium");
    expect(first).toHaveTextContent("Pending");
    expect(second).toHaveTextContent("a memorygarden-api");
    expect(second).toHaveTextContent("Out of date");
    expect(second).toHaveTextContent("Address, path");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });

  it("asks for the decided ones, shows who decided, and searches", async () => {
    const api = fake({ maintained: vi.fn(async (q: { state: string; q: string }) => (q.q ? page([]) : q.state === "decided" ? page([row({ state: "approved", decidedAt: NOW, decidedByName: "Sam Okafor" })]) : page([]))) });
    render(<RequestsAllPage api={api} meId={4} rev={0} />);
    expect(await screen.findByText("No requests are waiting.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Decided 3" }));
    const table = await screen.findByRole("table", { name: "Decided requests, newest first" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Memory", "From", "Kind", "Result", "Decided by", "Decided"]);
    expect(table).toHaveTextContent("Approved");
    expect(table).toHaveTextContent("Sam Okafor");
    expect(api.maintained).toHaveBeenLastCalledWith(expect.objectContaining({ state: "decided", sort: "decided" }));
    fireEvent.change(screen.getByLabelText("Search requests"), { target: { value: "zzz" } });
    expect(await screen.findByText("No request matches “zzz”.", undefined, { timeout: 3000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    await screen.findByRole("table", { name: "Decided requests, newest first" }, { timeout: 3000 });
  });

  it("pages only above 25 rows, with Back and Next", async () => {
    const api = fake({ maintained: vi.fn(async () => page([row()], { total: 60, counts: { pending: 60, decided: 0 } })) });
    render(<RequestsAllPage api={api} meId={4} rev={0} />);
    expect(await screen.findByRole("button", { name: "Back" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(api.maintained).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })), { timeout: 3000 });
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "100" } });
    await waitFor(() => expect(api.maintained).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, pageSize: 100 })), { timeout: 3000 });
  });

  it("says why the list could not be read", async () => {
    render(<RequestsAllPage api={fake({ maintained: vi.fn(async () => Promise.reject(new RespondError(500, { error: "The list broke", code: "x" }))) })} meId={4} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The list broke");
  });

  it("opens a row's request in the window, counts the reason as the board draws it, and reads the list again when it is decided", async () => {
    const api = fake();
    const { rerender } = render(
      <>
        <RequestsAllPage api={api} meId={4} rev={0} />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "feedback_api-errors" }));
    expect(window.location.hash).toBe(`#/me/memories/requests/${REQ}`);
    rerender(
      <>
        <RequestsAllPage api={api} meId={4} rev={0} open={REQ} />
        <Notices />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Reject…" }));
    const dlg = await screen.findByRole("dialog", { name: "Reject this request?" });
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "N/A" } });
    expect(dlg).toHaveTextContent("3 characters, 7 more needed (10 to 200)");
    expect(within(dlg).getByRole("button", { name: "Reject request" })).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "Take the address out." } });
    expect(dlg).toHaveTextContent("21 of 200 characters");
    fireEvent.click(within(dlg).getByRole("button", { name: "Reject request" }));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent(/Request rejected\. Sam Okafor is told, and reads your reason\. .+ is not touched\./));
    expect(window.location.hash).toBe("#/me/memories/requests");
  });

  it("draws the log of the request, and who moved the memory on for one out of date", async () => {
    const stale = row({ stale: true, baseVersionNumber: 2, currentVersionNumber: 3 });
    const log: RequestLogRow[] = [
      { t: NOW, outcome: "sent", action: "update", person: "Priya Raman", agentName: "orchard-1", fromVersion: 3, toVersion: null, reason: null },
      { t: NOW, outcome: "stale", action: "update", person: null, agentName: null, fromVersion: 3, toVersion: 4, reason: null },
      { t: NOW, outcome: "rejected", action: "update", person: "Sam Okafor", agentName: null, fromVersion: 3, toVersion: null, reason: "Not now, please." },
    ];
    const api = fake({ get: vi.fn(async () => detail({ request: stale, currentBy: { name: "Sam Okafor", t: NOW }, deciders: [{ personId: 4, person: "Ed", agent: null, may: true, why: "" }], reasons: { approve: "out-of-date" }, log })) });
    render(<RequestsAllPage api={api} meId={4} rev={0} open={REQ} />);
    const dlg = await screen.findByRole("dialog");
    expect(await within(dlg).findByTestId("request-stale")).toHaveTextContent("It was made from version 2, and the memory is now version 3 (Sam Okafor, Dec 10).");
    expect(within(dlg).getByTestId("request-stale")).toHaveTextContent("can send it again from version 3.");
    expect(within(dlg).queryByText("Kind")).toBeNull();
    expect(within(dlg).queryByTestId("deciders")).toBeNull();
    const table = within(dlg).getByTestId("request-log");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "Outcome", "What", "Person", "Agent"]);
    const [sent, noticed, rejected] = within(table).getAllByRole("row").slice(1);
    expect(sent).toHaveTextContent("SentUpdate from version 3Priya Ramanorchard-1");
    expect(noticed).toHaveTextContent("Out of dateMemory is now version 4");
    expect(rejected).toHaveTextContent("RejectedReason: Not now, please.Sam Okafor");
  });

  it("words each line of a request's log", () => {
    const x = (o: Partial<RequestLogRow>): RequestLogRow => ({ t: NOW, outcome: "sent", action: "add", person: null, agentName: null, fromVersion: null, toVersion: null, reason: null, ...o });
    expect(requestLogWhat(x({}))).toBe("Add");
    expect(requestLogWhat(x({ outcome: "approved", toVersion: 4 }))).toBe("Memory is now version 4");
    expect(requestLogWhat(x({ outcome: "approved" }))).toBe("");
    expect(requestLogWhat(x({ outcome: "rejected" }))).toBe("");
    expect(requestLogWhat(x({ outcome: "withdrawn" }))).toBe("");
  });

  it("draws the Outcome column's marks", () => {
    const { container } = render(
      <>
        {(["approved", "rejected", "withdrawn", "stale", "changed"] as const).map((o) => (
          <LogOutcome key={o} outcome={o} />
        ))}
      </>,
    );
    expect(container).toHaveTextContent("ApprovedRejectedWithdrawnOut of dateChanged");
  });
});

const ME: RespondMe = { signedIn: true, admin: false, id: 4, name: "Ed" } as unknown as RespondMe;
const OVERVIEW: MemoryOverview = { projects: [], global: 0, trash: 0, indexing: false } as unknown as MemoryOverview;
const entry = (id: number, over: object = {}) => ({ id, t: NOW, act: "open", memoryId: MEM, personId: 4, agentName: null, memoryName: "deploys", memoryOpenable: true, ...over });

function myLog(entries: unknown[], total = entries.length) {
  window.location.hash = "#/me/memories/log";
  const api = { overview: vi.fn(async () => OVERVIEW), log: vi.fn(async () => ({ ok: true, total, page: 1, pageSize: 25, entries })) } as unknown as MemoriesApi;
  render(<MyMemoriesPage me={ME} brainOn api={api} requests={fake()} access={{ record: vi.fn() }} rev={0} accessRev={0} now={NOW} />);
  return api;
}

describe("My log (#1680, board 34)", () => {
  it("names the memory on every line, links the one that can be opened, and says a cleared flag's reason", async () => {
    myLog([
      entry(3, { act: "unflag", clearReason: "Fixed in build.yml." }),
      entry(2, { agentName: "main", machine: "dev-laptop" }),
      entry(1, { act: "delete", memoryName: "old-port", memoryOpenable: false }),
    ]);
    const table = await screen.findByRole("table", { name: "My log, newest first" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "What", "Who"]);
    const [a, b, c] = within(table).getAllByRole("row").slice(1);
    expect(a).toHaveTextContent("Cleared the flag on deploys. Reason: Fixed in build.yml.You, in the console");
    expect(b).toHaveTextContent("Opened deploysYour agent main, on dev-laptop");
    expect(within(b!).getByRole("link", { name: "deploys" })).toHaveAttribute("href", `#/me/memories/memory/${MEM}`);
    expect(c).toHaveTextContent("Moved old-port to Recently deleted");
    expect(within(c!).queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Rows per page/)).toBeNull();
  });

  it("says nothing has happened, and pages a long log", async () => {
    myLog([]);
    expect(await screen.findByText("Nothing has happened yet")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
    cleanup();
    const api = myLog([entry(1)], 60);
    fireEvent.click(await screen.findByRole("button", { name: "Next" }));
    await waitFor(() => expect(api.log).toHaveBeenCalledWith(null, 2, 25), { timeout: 3000 });
  });
});

describe("the page in My memories", () => {
  it("is where the menu's Requests goes, and asks the server for every project's requests", async () => {
    window.location.hash = "#/me/memories/requests";
    const requests = fake();
    render(<MyMemoriesPage me={ME} brainOn api={{ overview: vi.fn(async () => OVERVIEW) } as unknown as MemoriesApi} requests={requests} access={{ record: vi.fn() }} rev={0} accessRev={0} now={NOW} />);
    await screen.findByRole("table", { name: "Pending requests, newest first" });
    expect(within(screen.getByRole("navigation", { name: "My memories" })).getByRole("link", { name: "Requests" })).toHaveAttribute("aria-current", "page");
  });

  it("asks the cross-project route with only the query it takes", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (calls.push(url), new Response(JSON.stringify({ ok: true }), { headers: { "content-type": "application/json" } }))));
    await requestsApi.maintained({ state: "pending", q: "", sort: "sent", dir: "desc", page: 1, pageSize: 50 });
    vi.unstubAllGlobals();
    expect(calls[0]).toContain("/brain/requests?state=pending&sort=sent&dir=desc&page=1&pageSize=50");
  });
});
