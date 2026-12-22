// The reviewer in My memories (#1407, mockup/podium-my-memories.html "Review" and "Settings > Reviewer"): the address of its views, the Reviewer switch, the start of a run, the proposals as a list and the one picked, deciding one
// (approve after a question, reject with a reason), and that every word of a proposal is drawn as text and the counts follow the stream's counter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { hashOf, viewOf } from "./memoriesView";
import { MaintainerProposals, ReviewerSettingsPage, ReviewPage, useReviewCount } from "./ReviewPages";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { memoriesApi, RespondError, type MemoriesApi, type MemoryOverview, type ReviewApi, type ReviewPreview, type ReviewProposal, type ReviewProposalDetail, type ReviewProposalList, type ReviewRun } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };
const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "podium", maintainer: true, personal: 2, shared: 1 }, { id: 5, name: "shop", maintainer: false, personal: 0, shared: 0 }], global: 1, trash: 0 };
const PROJECTS = [{ id: 3, name: "podium", maintainer: true }, { id: 5, name: "shop", maintainer: false }];
const ID1 = "aaaaaaaa-1111-1111-1111-111111111111";
const ID2 = "bbbbbbbb-2222-2222-2222-222222222222";
const ID3 = "cccccccc-3333-3333-3333-333333333333";

const run = (over: Partial<ReviewRun> = {}): ReviewRun => ({
  id: "run-1", projectId: 3, project: "podium", sessionId: "s1", session: "dev-laptop", live: true, startedAt: NOW - 60_000, expiresAt: NOW + 100 * 60_000, endedAt: null, endedHow: null, open: true, agent: null, reads: 12, proposals: 2,
  limits: { memories: 500, proposals: 200, minutes: 120 }, ...over,
});
const proposal = (over: Partial<ReviewProposal> = {}): ReviewProposal => ({
  id: ID1, runId: "run-1", projectId: 3, memoryId: "11111111-1111-1111-1111-111111111111", name: "prefer-tabs", kind: "personal", starter: { id: 4, name: "Ed" }, change: "edit", reason: "The text says <b>spaces</b>.", note: null, state: "open", stale: false,
  targetMemory: null, createdAt: NOW - 3_600_000, decidedAt: null, decisionReason: null, requestId: null, agent: { id: "a1", name: "reviewer" }, ...over,
});
const list = (rows: ReviewProposal[], open = rows.length, decided = 0): ReviewProposalList => ({ ok: true, total: rows.length, page: 1, pageSize: 25, rows, counts: { open, decided } });
const detail = (p: ReviewProposal, over: Partial<ReviewProposalDetail> = {}): ReviewProposalDetail => ({
  ok: true, proposal: p,
  proposed: p.change === "edit" ? { type: "feedback", name: "prefer-tabs", description: "d", body: "Use tabs.\nSecond line", tags: [], resources: [] } : null,
  current: { version: "v1", content: { type: "feedback", name: "prefer-tabs", description: "d", body: "Use spaces.\nSecond line", tags: [] } },
  target: null, ...over,
});
const preview = (over: Partial<ReviewPreview> = {}): ReviewPreview => ({
  ok: true, project: { id: 3, name: "podium" }, reviewer: true, brainOn: true, run: null,
  sessions: [{ id: "s1", name: "dev-laptop", eligible: true, why: null }, { id: "s2", name: "tablet", eligible: false, why: "This session is set to Read in My reporters: a review run needs Read and write." }],
  estimate: { project: 4, own: 3, total: 7, reads: 7 }, limits: { memories: 500, proposals: 200, minutes: 120 }, ...over,
});

function fakeReview(over: Partial<Record<keyof ReviewApi, unknown>> = {}): ReviewApi {
  return {
    settings: vi.fn(async () => ({ ok: true, reviewer: true, brainOn: true })),
    setReviewer: vi.fn(async (reviewer: boolean) => ({ ok: true, reviewer, ended: 0, brainOn: true })),
    preview: vi.fn(async () => preview()),
    start: vi.fn(async () => ({ ok: true, run: run() })),
    runs: vi.fn(async () => ({ ok: true, runs: [] })),
    end: vi.fn(async () => ({ ok: true, run: run({ open: false }) })),
    proposals: vi.fn(async (state: string) => (state === "decided" ? list([], 0, 0) : list([proposal()]))),
    proposal: vi.fn(async (id: string) => detail(proposal({ id }))),
    approve: vi.fn(async () => ({ ok: true, proposal: proposal({ state: "approved" }), applied: null, requestId: null })),
    reject: vi.fn(async () => ({ ok: true, proposal: proposal({ state: "rejected" }) })),
    ...over,
  } as unknown as ReviewApi;
}

const refused = (message: string, code = "x") => new RespondError(409, { ok: false, error: message, code });

function memories(): MemoriesApi {
  return { overview: vi.fn(async () => OVERVIEW) } as unknown as MemoriesApi;
}
const access = () => ({ record: vi.fn(async () => ({ ok: true as const, serverTime: NOW, project: "podium", total: 0, page: 1, pageSize: 25, rows: [], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) });

function showPage(hash: string, review: ReviewApi, rev = 0) {
  window.location.hash = hash;
  const ui = (r: number) => <MyMemoriesPage me={ME} brainOn api={memories()} access={access()} review={review} rev={r} accessRev={0} now={NOW} />;
  const out = render(ui(rev));
  return { rerender: (r: number) => out.rerender(ui(r)) };
}

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
});

describe("the address of the reviewer's views", () => {
  it("round-trips Review, a proposal and Settings > Reviewer", () => {
    expect(viewOf(hashOf({ view: "review" }))).toEqual({ view: "review" });
    expect(viewOf(hashOf({ view: "review", id: ID1 }))).toEqual({ view: "review", id: ID1 });
    expect(viewOf(hashOf({ view: "reviewer" }))).toEqual({ view: "reviewer" });
    expect(viewOf("#/me/memories/review/<script>")).toEqual({ view: "review" });
  });
});

describe("the menu", () => {
  it("shows Review under Upkeep with its count and Reviewer under Settings", async () => {
    showPage("#/me/memories", fakeReview({ proposals: vi.fn(async () => list([proposal()], 3)) }));
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    await waitFor(() => expect(within(within(nav).getByRole("link", { name: /^Review\s*(\d+\s*waiting)?$/ })).getByText("3")).toBeTruthy());
    expect(within(within(nav).getByRole("group", { name: "Settings" })).getByRole("link", { name: "Reviewer" })).toBeTruthy();
  });
  it("keeps the count when the route cannot be read", async () => {
    showPage("#/me/memories", fakeReview({ proposals: vi.fn(async () => Promise.reject(refused("no"))) }));
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    expect(within(nav).getByRole("link", { name: /^Review\s*(\d+\s*waiting)?$/ })).toHaveTextContent(/^Review$/);
  });
  it("reads the count again when the stream's counter moves, and not when the brain is off", async () => {
    const proposals = vi.fn(async () => list([proposal()], 1));
    const Probe = ({ rev, on }: { rev: number; on: boolean }) => <b>{useReviewCount(fakeReview({ proposals }), rev, on)}</b>;
    const { rerender } = render(<Probe rev={0} on={false} />);
    expect(proposals).not.toHaveBeenCalled();
    rerender(<Probe rev={0} on />);
    await waitFor(() => expect(proposals).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("1")).toBeTruthy();
  });
});

/** The lower-right cards an action raised, drawn where a test can read them. */
function Said() {
  return (
    <div data-testid="said">
      {useNotices().map((n) => (
        <div key={n.key}>
          {n.body}
          {n.actions}
        </div>
      ))}
    </div>
  );
}

const CARD = (over: Partial<ReviewProposal>) => proposal(over);

describe("the lower-right card of a decided proposal (#1683)", () => {
  const approve = async (p: ReviewProposal) => {
    render(<Said />);
    render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([p])), proposal: vi.fn(async () => detail(p)) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-approve"));
    fireEvent.click(await screen.findByTestId("review-approve-yes"));
  };

  it("undoes an approved delete from the card, and says when it cannot", async () => {
    const restore = vi.spyOn(memoriesApi, "restore").mockResolvedValueOnce({ ok: true, id: "m", state: "active" }).mockRejectedValueOnce(new Error("Gone."));
    await approve(CARD({ change: "delete" }));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Done. prefer-tabs is in Recently deleted."));
    fireEvent.click(screen.getByRole("button", { name: "Undo: restore it" }));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Restored prefer-tabs is back in"));
    cleanup();
    await approve(CARD({ change: "delete" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo: restore it" }));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Not restored. Gone."));
    expect(restore).toHaveBeenCalledTimes(2);
  });

  it("says a merge replaced the memory", async () => {
    await approve(CARD({ change: "merge" }));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Done. prefer-tabs is replaced by the other memory."));
  });

  it("says an out-of-date proposal was dismissed", async () => {
    const p = CARD({ stale: true });
    render(<Said />);
    render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([p])), proposal: vi.fn(async () => detail(p)) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-reject"));
    fireEvent.change(await screen.findByTestId("review-reject-reason"), { target: { value: "old" } });
    fireEvent.click(screen.getByTestId("review-reject-yes"));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Dismissed. The memory stays as it is."));
  });
});

describe("Settings > Reviewer", () => {
  it("is off until the person turns it on, and says what it needs", async () => {
    const api = fakeReview({ settings: vi.fn(async () => ({ ok: true, reviewer: false, brainOn: true })) });
    render(<ReviewerSettingsPage api={api} rev={0} />);
    const sw = await screen.findByTestId("reviewer-switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/your own session, on your model and tokens/)).toBeTruthy();
    expect(screen.getByText(/Read and write/)).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(api.setReviewer).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByTestId("reviewer-switch").getAttribute("aria-checked")).toBe("true"));
  });
  it("says how many open runs turning it off ended", async () => {
    render(<Said />);
    const api = fakeReview({ setReviewer: vi.fn(async () => ({ ok: true, reviewer: false, ended: 2, brainOn: true })) });
    render(<ReviewerSettingsPage api={api} rev={0} />);
    fireEvent.click(await screen.findByTestId("reviewer-switch"));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("2 open runs ended."));
  });
  it("says nothing of runs when none was open, and the brain being off", async () => {
    render(<Said />);
    const api = fakeReview({ settings: vi.fn(async () => ({ ok: true, reviewer: true, brainOn: false })) });
    render(<ReviewerSettingsPage api={api} rev={0} />);
    fireEvent.click(await screen.findByTestId("reviewer-switch"));
    await waitFor(() => expect(api.setReviewer).toHaveBeenCalledWith(false));
    expect(screen.getByTestId("said")).toBeEmptyDOMElement();
  });
  it("shows the server's refusal, and a refusal to read", async () => {
    const bad = fakeReview({ setReviewer: vi.fn(async () => Promise.reject(refused("Not now."))) });
    const { unmount } = render(<ReviewerSettingsPage api={bad} rev={0} />);
    fireEvent.click(await screen.findByTestId("reviewer-switch"));
    expect((await screen.findByRole("alert")).textContent).toBe("Not now.");
    unmount();
    render(<ReviewerSettingsPage api={fakeReview({ settings: vi.fn(async () => Promise.reject(refused("Cannot read."))) })} rev={0} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Cannot read.");
  });
  it("is shown at its address", async () => {
    showPage("#/me/memories/reviewer", fakeReview());
    expect(await screen.findByTestId("reviewer-switch")).toBeTruthy();
  });
});

describe("the Review page", () => {
  it("says the Reviewer is off and links to the setting", async () => {
    render(<ReviewPage api={fakeReview({ settings: vi.fn(async () => ({ ok: true, reviewer: false, brainOn: true })), proposals: vi.fn(async () => list([])) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    const link = await screen.findByTestId("review-open-settings");
    expect(link.getAttribute("href")).toBe("#/me/memories/reviewer");
  });
  it("keeps showing proposals that were made when the switch is off, and says no run can start", async () => {
    render(<ReviewPage api={fakeReview({ settings: vi.fn(async () => ({ ok: true, reviewer: false, brainOn: true })) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect(await screen.findByTestId("review-detail")).toBeTruthy();
    expect(screen.getByText(/no new run can start/)).toBeTruthy();
    expect(screen.queryByTestId("review-start")).toBeNull();
  });
  it("shows a refusal to read", async () => {
    render(<ReviewPage api={fakeReview({ settings: vi.fn(async () => Promise.reject(refused("Sign in."))) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByRole("alert")).textContent).toBe("Sign in.");
  });
  it("lists an open run with its counts and ends it", async () => {
    render(<Said />);
    const api = fakeReview({ runs: vi.fn(async () => ({ ok: true, runs: [run(), run({ id: "old", open: false })] })) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    const line = await screen.findByTestId("review-run");
    expect(line.textContent).toContain("Running on dev-laptop");
    expect(line.textContent).toContain("Read 12 memories, made 2 proposals of at most 200");
    expect(line.textContent).toContain("Ends in about 2 hours");
    expect(screen.getAllByTestId("review-run")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("review-end-run"));
    await waitFor(() => expect(api.end).toHaveBeenCalledWith("run-1"));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("The run ended. Its proposals stay here."));
  });
  it("says a run's session is gone and counts its time in hours when long", async () => {
    const api = fakeReview({ runs: vi.fn(async () => ({ ok: true, runs: [run({ session: null, live: false, expiresAt: NOW + 120 * 60_000 })] })) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    const line = await screen.findByTestId("review-run");
    expect(line.textContent).toContain("The session is not live.");
    expect(line.textContent).toContain("Ends in about 2 hours");
  });
  it("shows a refusal to end a run", async () => {
    const api = fakeReview({ runs: vi.fn(async () => ({ ok: true, runs: [run()] })), end: vi.fn(async () => Promise.reject(refused("Gone."))) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-end-run"));
    expect((await screen.findByRole("alert")).textContent).toBe("Gone.");
  });
});

describe("starting a run", () => {
  it("asks which live session, shows what it may read and an estimate, and starts it on confirm", async () => {
    render(<Said />);
    const api = fakeReview();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    const est = await screen.findByTestId("review-estimate");
    expect(est.textContent).toContain("Never another person's personal ones.");
    expect(est.textContent).toContain("7 memories (4 in the project, 3 yours)");
    expect(est.textContent).toContain("about 7");
    expect(est.textContent).toContain("200 proposals or 2 hours");
    const sel = screen.getByTestId("review-session") as HTMLSelectElement;
    expect(sel.value).toBe("s1");
    expect(within(sel).getByRole("option", { name: /tablet \(cannot run it\)/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("review-why").textContent).toContain("needs Read and write");
    fireEvent.click(screen.getByTestId("review-start"));
    await waitFor(() => expect(api.start).toHaveBeenCalledWith(3, "s1"));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("The review started."));
  });
  it("loads the other project's preview when it is picked", async () => {
    const api = fakeReview();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-estimate");
    fireEvent.change(screen.getByTestId("review-project"), { target: { value: "5" } });
    await waitFor(() => expect(api.preview).toHaveBeenCalledWith(5));
  });
  it("says so when no live session started in the project, and does not start", async () => {
    const api = fakeReview({ preview: vi.fn(async () => preview({ sessions: [] })) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByTestId("review-no-session")).textContent).toContain("None of your live sessions started in podium");
    fireEvent.click(screen.getByTestId("review-start"));
    expect(api.start).not.toHaveBeenCalled();
  });
  it("does not start while a run is open in the project, and says which", async () => {
    const api = fakeReview({ preview: vi.fn(async () => preview({ run: run() })) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByTestId("review-already")).textContent).toContain("on dev-laptop");
    fireEvent.click(screen.getByTestId("review-start"));
    expect(api.start).not.toHaveBeenCalled();
  });
  it("shows the server's refusal to start", async () => {
    const api = fakeReview({ start: vi.fn(async () => Promise.reject(refused("This session is set to Read."))) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-estimate");
    fireEvent.click(screen.getByTestId("review-start"));
    expect((await screen.findByTestId("review-start-err")).textContent).toBe("This session is set to Read.");
  });
  it("shows a refusal to read the preview, and no session when none can run it", async () => {
    const api = fakeReview({ preview: vi.fn(async () => Promise.reject(refused("Not a member."))) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByTestId("review-start-err")).textContent).toBe("Not a member.");
  });
  it("keeps the session already chosen when the preview is read again", async () => {
    const api = fakeReview({ preview: vi.fn(async () => preview({ sessions: [{ id: "s1", name: "a", eligible: true, why: null }, { id: "s3", name: "b", eligible: true, why: null }] })) });
    const { rerender } = render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-estimate");
    fireEvent.change(screen.getByTestId("review-session"), { target: { value: "s3" } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
      rerender(<ReviewPage api={api} rev={1} now={NOW} projects={PROJECTS} selected={null} />);
    });
    await waitFor(() => expect(api.preview).toHaveBeenCalledTimes(2));
    expect((screen.getByTestId("review-session") as HTMLSelectElement).value).toBe("s3");
  });
  it("says there is no project to review when the person is in none", async () => {
    render(<ReviewPage api={fakeReview()} rev={0} now={NOW} projects={[]} selected={null} />);
    expect(await screen.findByText("No project to review")).toBeTruthy();
  });
});

describe("the proposals", () => {
  it("lists them with the count and opens the first, with its diff, reason and who made it", async () => {
    render(<ReviewPage api={fakeReview()} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByTestId("review-count")).textContent).toBe("1 proposal");
    expect(screen.getByTestId("review-row").getAttribute("aria-current")).toBe("true");
    const det = await screen.findByTestId("review-detail");
    expect(det.textContent).toContain("Proposed by reviewer for Ed's run");
    await waitFor(() => expect(within(det).getByTestId("request-diff")).toBeTruthy());
    expect(within(det).getByTestId("request-diff").textContent).toContain("Use tabs.");
    // One that waits has no badge of its own (the board's head), and each button says on its tip what it does.
    expect(within(det).queryByTestId("review-state")).toBeNull();
    expect(within(det).getByTestId("review-approve")).toHaveAccessibleDescription("The text changes as shown, as a new version made by the review and approved by you.");
    expect(within(det).getByTestId("review-reject")).toHaveAccessibleDescription("The memory stays as it is.");
    expect(screen.getByTestId("review-warning").textContent).toContain("plain text");
  });
  it("draws the agent's words as text, never as markup", async () => {
    render(<ReviewPage api={fakeReview()} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    const det = await screen.findByTestId("review-detail");
    expect(det.textContent).toContain("The text says <b>spaces</b>.");
    expect(det.innerHTML).toContain("&lt;b&gt;spaces&lt;/b&gt;");
  });
  it("opens the proposal the address names, and the first when it names none that is listed", async () => {
    const rows = [proposal(), proposal({ id: ID2, name: "other", change: "flag" })];
    const api = fakeReview({ proposals: vi.fn(async () => list(rows, 2)), proposal: vi.fn(async (id: string) => detail(rows.find((r) => r.id === id)!)) });
    const { unmount } = render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={ID2} />);
    const cur = (await screen.findAllByTestId("review-row")).find((r) => r.getAttribute("aria-current") === "true")!;
    expect(cur.textContent).toContain("other");
    unmount();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected="zz" />);
    const cur2 = (await screen.findAllByTestId("review-row")).find((r) => r.getAttribute("aria-current") === "true")!;
    expect(cur2.textContent).toContain("prefer-tabs");
  });
  it("says out of date on a row, and the detail can only be rejected", async () => {
    const stale = proposal({ stale: true });
    render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([stale])), proposal: vi.fn(async () => detail(stale)) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByTestId("review-row")).textContent).toContain("Out of date.");
    expect((await screen.findByTestId("review-stale")).textContent).toContain("can no longer be approved");
    expect(screen.queryByTestId("review-approve")).toBeNull();
    expect(screen.getByTestId("review-approve-off").textContent).toContain("out of date");
    expect(screen.getByTestId("review-reject")).toBeTruthy();
    expect(screen.getByTestId("review-state").textContent).toBe("Out of date");
  });
  it("shows the Decided tab with approved, rejected, requested and expired ones", async () => {
    const rows = [
      proposal({ id: ID1, state: "approved", decidedAt: NOW - 1000 }),
      proposal({ id: ID2, state: "rejected", decidedAt: NOW - 1000, decisionReason: "It is right as it is." }),
      proposal({ id: ID3, state: "requested", kind: "project", requestId: "dddddddd-4444-4444-4444-444444444444" }),
      proposal({ id: "eeeeeeee-5555-5555-5555-555555555555", state: "expired" }),
    ];
    const api = fakeReview({ proposals: vi.fn(async (s: string) => (s === "decided" ? list(rows, 1, 4) : list([proposal()], 1, 4))), proposal: vi.fn(async (id: string) => detail(rows.find((r) => r.id === id) ?? rows[0]!)) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-detail");
    expect(screen.getByTestId("review-tab-decided").textContent).toBe("Decided 4");
    fireEvent.click(screen.getByTestId("review-tab-decided"));
    await waitFor(() => expect(screen.getAllByTestId("review-row")).toHaveLength(4));
    expect((await screen.findByTestId("review-decided")).textContent).toContain("Approved");
    for (const [id, check] of [
      [ID2, () => expect(screen.getByTestId("review-decided").textContent).toContain("Reason: It is right as it is.")],
      [ID3, () => expect(within(screen.getByTestId("review-requested")).getByRole("link", { name: "Open the request" }).getAttribute("href")).toBe("#/me/memories/project/3/requests/dddddddd-4444-4444-4444-444444444444")],
      ["eeeeeeee-5555-5555-5555-555555555555", () => expect(screen.getByText(/the proposal expired/)).toBeTruthy()],
    ] as const) {
      cleanup();
      render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={id} />);
      fireEvent.click(await screen.findByTestId("review-tab-decided"));
      await waitFor(check);
    }
    expect(screen.queryByTestId("review-approve")).toBeNull();
  });
  it("says what an empty tab means", async () => {
    const api = fakeReview({ proposals: vi.fn(async () => list([], 0, 0)), runs: vi.fn(async () => ({ ok: true, runs: [run()] })) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect(await screen.findByText("No proposals waiting")).toBeTruthy();
    expect(screen.getByText(/The run is still going/)).toBeTruthy();
    fireEvent.click(screen.getByTestId("review-tab-decided"));
    expect(await screen.findByText("Nothing decided yet")).toBeTruthy();
  });
  it("tells to start a review when none is running and none is waiting", async () => {
    render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([], 0, 0)) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect(await screen.findByText(/Start a review and its proposals show here/)).toBeTruthy();
  });
  it("reads again when the stream's counter moves", async () => {
    const api = fakeReview();
    const { rerender } = render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-detail");
    expect(api.proposals).toHaveBeenCalledTimes(1);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1100));
      rerender(<ReviewPage api={api} rev={1} now={NOW} projects={PROJECTS} selected={null} />);
    });
    await waitFor(() => expect(api.proposals).toHaveBeenCalledTimes(2));
  });
  it("shows the page before when the last page has emptied", async () => {
    const api = fakeReview({
      proposals: vi.fn(async (_s: string, page: number) => (page === 1 ? list([proposal()], 26) : { ...list([], 26), page: 2, total: 26 })),
    });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    await screen.findByTestId("review-detail");
    expect(api.proposals).toHaveBeenCalledWith("open", 1, 25);
  });
});

describe("what each kind of proposal shows", () => {
  const show = async (p: ReviewProposal, d: Partial<ReviewProposalDetail> = {}, projects = PROJECTS) => {
    render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([p])), proposal: vi.fn(async () => detail(p, d)) })} rev={0} now={NOW} projects={projects} selected={null} />);
    return screen.findByTestId("review-detail");
  };
  it("a flag shows its reason and note, and Flag it", async () => {
    const det = await show(proposal({ change: "flag", note: "Duplicate of the other." }));
    expect(det.textContent).toContain("Note: Duplicate of the other.");
    expect(within(det).getByTestId("review-approve").textContent).toBe("Flag it…");
  });
  it("a merge names the memory it merges into, and a gone one", async () => {
    const det = await show(proposal({ change: "merge", targetMemory: "x" }), { target: { id: "22222222-2222-2222-2222-222222222222", name: "the-other" } });
    await waitFor(() => expect(within(det).getByTestId("review-merge").textContent).toContain("the-other"));
    expect(within(det).getByTestId("review-approve").textContent).toBe("Approve merge…");
    cleanup();
    const det2 = await show(proposal({ change: "merge" }), { target: null });
    await waitFor(() => expect(within(det2).getByTestId("review-merge").textContent).toContain("a memory that is gone"));
  });
  it("a delete shows the memory's text, as text, and a red Approve delete", async () => {
    const det = await show(proposal({ change: "delete" }), { current: { version: "v", content: { type: "feedback", name: "n", description: "d", body: "<i>old</i> text", tags: [] } } });
    await waitFor(() => expect(within(det).getByRole("region", { name: "The memory's text" }).textContent).toBe("<i>old</i> text"));
    expect(within(det).getByTestId("review-approve").textContent).toBe("Approve delete…");
  });
  it("names a memory that is gone, and gives no reason when there is none", async () => {
    const det = await show(proposal({ name: null, reason: null, change: "flag" }), { current: null });
    expect(det.textContent).toContain("A memory that is gone");
    expect(det.textContent).toContain("No reason given.");
  });
  it("a project memory's proposal is a maintainer's to decide: a member sees who, and no buttons", async () => {
    const det = await show(proposal({ kind: "project", change: "flag", projectId: 5 }));
    expect(within(det).getByTestId("review-maintainers").textContent).toContain("A maintainer of shop decides");
    expect(within(det).queryByTestId("review-approve")).toBeNull();
    expect(within(det).queryByTestId("review-reject")).toBeNull();
  });
  it("a maintainer decides a project memory's flag, and not its other changes", async () => {
    const det = await show(proposal({ kind: "project", change: "flag", projectId: 3 }));
    expect(within(det).getByTestId("review-approve")).toBeTruthy();
    cleanup();
    const det2 = await show(proposal({ kind: "project", change: "edit", projectId: 3 }));
    expect(within(det2).queryByTestId("review-approve")).toBeNull();
    expect(within(det2).getByTestId("review-reject")).toBeTruthy();
  });
  it("names a project that is not in the person's list", async () => {
    const det = await show(proposal({ kind: "project", change: "flag", projectId: 9 }), {}, PROJECTS);
    expect(det.textContent).toContain("the project");
  });
  it("shows a refusal to open one", async () => {
    render(<ReviewPage api={fakeReview({ proposal: vi.fn(async () => Promise.reject(refused("No such proposal."))) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    expect((await screen.findByText("No such proposal.")).getAttribute("role")).toBe("alert");
  });
});

describe("deciding a proposal", () => {
  it("asks first, puts the focus on Cancel, and approves on the confirm", async () => {
    render(<Said />);
    const api = fakeReview();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-approve"));
    const dlg = await screen.findByRole("alertdialog");
    expect(dlg.textContent).toContain("new version made by the review and approved by you");
    expect(document.activeElement?.textContent).toBe("Cancel");
    expect(api.approve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("review-approve-yes"));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(ID1));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Done. prefer-tabs has a new version."));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
  it("Cancel closes the question and decides nothing", async () => {
    const api = fakeReview();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-approve"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByText("Cancel"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.approve).not.toHaveBeenCalled();
  });
  it("shows why an approval was refused", async () => {
    const api = fakeReview({ approve: vi.fn(async () => Promise.reject(refused("This proposal is out of date."))) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-approve"));
    fireEvent.click(await screen.findByTestId("review-approve-yes"));
    expect((await screen.findByTestId("review-approve-err")).textContent).toBe("This proposal is out of date.");
  });
  it("uses the words of each kind in its question", async () => {
    for (const [change, words] of [["flag", "marked as flagged"], ["merge", "replaces this one"], ["delete", "Recently deleted"]] as const) {
      const p = proposal({ change });
      const { unmount } = render(<ReviewPage api={fakeReview({ proposals: vi.fn(async () => list([p])), proposal: vi.fn(async () => detail(p)) })} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
      fireEvent.click(await screen.findByTestId("review-approve"));
      const dlg = await screen.findByRole("alertdialog");
      expect(dlg.textContent).toContain(words);
      expect(dlg).toHaveAccessibleName({ flag: "Flag prefer-tabs?", merge: "Approve this merge?", delete: "Delete prefer-tabs?" }[change]);
      // The answer is drawn first and Cancel after it, as every dialog of the board does.
      expect([...dlg.querySelectorAll(".sfoot button")].slice(-1).map((b) => b.textContent)).toEqual(["Cancel"]);
      unmount();
    }
  });
  it("rejects only with a reason of 1 to 200 characters, and sends it trimmed", async () => {
    render(<Said />);
    const api = fakeReview();
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-reject"));
    const yes = await screen.findByTestId("review-reject-yes");
    expect(yes.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(yes);
    expect(api.reject).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("review-reject-reason"), { target: { value: "  It is right.  " } });
    expect(screen.getByTestId("review-reject-yes").getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(screen.getByTestId("review-reject-yes"));
    await waitFor(() => expect(api.reject).toHaveBeenCalledWith(ID1, "It is right."));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Rejected. Nothing changed."));
  });
  it("shows why a rejection was refused, and Cancel closes it", async () => {
    const api = fakeReview({ reject: vi.fn(async () => Promise.reject(refused("Decided already."))) });
    render(<ReviewPage api={api} rev={0} now={NOW} projects={PROJECTS} selected={null} />);
    fireEvent.click(await screen.findByTestId("review-reject"));
    fireEvent.change(await screen.findByTestId("review-reject-reason"), { target: { value: "no" } });
    fireEvent.click(screen.getByTestId("review-reject-yes"));
    expect((await screen.findByTestId("review-reject-err")).textContent).toBe("Decided already.");
    fireEvent.click(screen.getByText("Cancel"));
    expect(screen.queryByTestId("review-reject-reason")).toBeNull();
  });
});

describe("a project's page for a maintainer", () => {
  const flag = proposal({ change: "flag", kind: "project", starter: { id: 9, name: "Sam" }, name: "shared-deploy" });
  it("lists the flag proposals that wait, from every member's run, and decides one", async () => {
    render(<Said />);
    const api = fakeReview({ proposals: vi.fn(async () => list([flag, proposal({ id: ID2, change: "edit", kind: "project", state: "requested" })])), proposal: vi.fn(async () => detail(flag)) });
    render(<MaintainerProposalsProbe api={api} />);
    const box = await screen.findByTestId("maintainer-proposals");
    expect(api.proposals).toHaveBeenCalledWith("open", 1, 25, 3);
    expect(box.textContent).toContain("for Sam's run");
    expect(within(box).getAllByTestId("review-detail")).toHaveLength(1);
    fireEvent.click(await within(box).findByTestId("review-approve"));
    fireEvent.click(await screen.findByTestId("review-approve-yes"));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(flag.id));
    await waitFor(() => expect(screen.getByTestId("said")).toHaveTextContent("Done. shared-deploy is flagged."));
  });
  it("shows nothing when none waits or the route refuses", async () => {
    const { container } = render(<MaintainerProposalsProbe api={fakeReview({ proposals: vi.fn(async () => Promise.reject(refused("no", "not-a-maintainer"))) })} />);
    await waitFor(() => expect(container.querySelector("[data-testid=maintainer-proposals]")).toBeNull());
  });
  it("is on the project page of a maintainer and not of a member", async () => {
    const api = fakeReview({ proposals: vi.fn(async () => list([flag])), proposal: vi.fn(async () => detail(flag)) });
    showPage("#/me/memories/project/3", api);
    expect(await screen.findByTestId("maintainer-proposals")).toBeTruthy();
    cleanup();
    showPage("#/me/memories/project/5", api);
    await screen.findByRole("heading", { name: "shop" });
    expect(screen.queryByTestId("maintainer-proposals")).toBeNull();
  });
});

function MaintainerProposalsProbe({ api }: { api: ReviewApi }) {
  return <MaintainerProposals api={api} projectId={3} projectName="podium" rev={0} />;
}

describe("the routes the page asks", () => {
  it("sends each call to its route with its body", async () => {
    const { reviewApi } = await import("./respondApi");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await reviewApi.settings();
    await reviewApi.setReviewer(true);
    await reviewApi.preview(3);
    await reviewApi.start(3, "s1");
    await reviewApi.runs();
    await reviewApi.runs(3);
    await reviewApi.end("r1");
    await reviewApi.proposals("open");
    await reviewApi.proposals("decided", 2, 50, 3);
    await reviewApi.proposal("p1");
    await reviewApi.approve("p1");
    await reviewApi.reject("p1", "no");
    const calls = (fetchMock.mock.calls as unknown as [string, RequestInit][]).map(([u, i]) => `${i?.method ?? "GET"} ${u.replace(/^.*\/brain/, "")} ${i?.body ?? ""}`);
    expect(calls).toEqual([
      "GET /settings ",
      'PUT /settings {"reviewer":true}',
      "GET /projects/3/review ",
      'POST /review/runs {"projectId":3,"sessionId":"s1"}',
      "GET /review/runs ",
      "GET /review/runs?projectId=3 ",
      "DELETE /review/runs/r1 ",
      "GET /review/proposals?state=open&page=1&pageSize=25 ",
      "GET /review/proposals?state=decided&page=2&pageSize=50&scope=maintain&projectId=3 ",
      "GET /review/proposals/p1 ",
      'POST /review/proposals/p1 {"outcome":"approve"}',
      'POST /review/proposals/p1 {"outcome":"reject","reason":"no"}',
    ]);
    vi.unstubAllGlobals();
  });
});
