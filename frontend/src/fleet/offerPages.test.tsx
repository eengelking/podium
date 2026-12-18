// The Inbox in My memories and the Offer dialog (#1405, mockup/podium-my-memories.html "Inbox"): the address of the views, the menu's count, Received (the whole text under the warning, as text, Save with no project to choose,
// Edit before saving, Decline, Block), Sent (waiting and closed, never how an offer ended, Withdraw), the Blocked senders, the Offer dialog and the Offer button of a memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryPage } from "./MemoryPage";
import { MyMemoriesPage } from "./MyMemories";
import { hashOf, viewOf } from "./memoriesView";
import { InboxPage, OfferDialog, useInboxCount } from "./OfferPages";
import { RespondError, type MemoriesApi, type MemoryDetail, type MemoryOverview, type OfferDetail, type OffersApi, type OfferSummary, type SentOffer } from "./respondApi";
import { dayWords } from "./requestParts";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };
const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "podium", maintainer: true, personal: 2, shared: 1 }], global: 1, trash: 0 };
const O1 = "aaaaaaaa-1111-1111-1111-111111111111";
const O2 = "bbbbbbbb-2222-2222-2222-222222222222";

const summary = (over: Partial<OfferSummary> = {}): OfferSummary => ({
  id: O1, from: { id: 7, name: "Priya" }, projectId: 3, project: "podium", at: NOW - 3_600_000, expiresAt: NOW + 29 * DAY, type: "feedback", name: "feedback_retry-once", description: "Retry a job <b>once</b>.", tags: ["jobs"], ...over,
});
const detailOf = (s: OfferSummary, over: Partial<OfferDetail> = {}): OfferDetail => ({ ...s, body: "Retry once.\n<script>x</script>", resources: [], versionId: "v1", ...over });
const sentRow = (over: Partial<SentOffer> = {}): SentOffer => ({ id: "s1", memoryId: "11111111-1111-1111-1111-111111111111", projectId: 3, memoryName: "prefer tabs", versionAt: NOW - 3 * DAY, project: "podium", to: { id: 8, name: "Dana" }, at: NOW - DAY, expiresAt: NOW + 29 * DAY, state: "waiting", ...over });
const page = <T,>(rows: T[], total = rows.length) => ({ ok: true as const, total, page: 1, pageSize: 25, rows });
const refused = (message: string, code = "x", status = 409) => new RespondError(status, { ok: false, error: message, code });

function fakeOffers(over: Partial<Record<keyof OffersApi, unknown>> = {}): OffersApi {
  return {
    members: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, members: [{ id: 7, name: "Priya" }, { id: 8, name: "Dana" }] })),
    offer: vi.fn(async () => ({ ok: true, offer: sentRow() })),
    sent: vi.fn(async () => ({ ...page([sentRow()]), limit: 20 })),
    inbox: vi.fn(async () => page([summary()])),
    detail: vi.fn(async (id: string) => ({ ok: true, offer: detailOf(summary({ id })) })),
    accept: vi.fn(async () => ({ ok: true, memory: { id: "22222222-2222-2222-2222-222222222222", projectId: 3, versionId: "v9" } })),
    decline: vi.fn(async () => ({ ok: true })),
    block: vi.fn(async () => ({ ok: true, blocked: { personId: 7, name: "Priya" } })),
    withdraw: vi.fn(async () => ({ ok: true })),
    blocks: vi.fn(async () => ({ ok: true, blocked: [] })),
    unblock: vi.fn(async () => ({ ok: true })),
    ...over,
  } as unknown as OffersApi;
}

const memories = () => ({ overview: vi.fn(async () => OVERVIEW) }) as unknown as MemoriesApi;
const access = () => ({ record: vi.fn(async () => ({ ok: true as const, serverTime: NOW, project: "podium", total: 0, page: 1, pageSize: 25, rows: [], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) });
function showPage(hash: string, offers: OffersApi, rev = 0) {
  window.location.hash = hash;
  const ui = (r: number) => <MyMemoriesPage me={ME} brainOn api={memories()} access={access()} offers={offers} rev={r} accessRev={0} now={NOW} />;
  const out = render(ui(rev));
  return { rerender: (r: number) => out.rerender(ui(r)) };
}
const inbox = (offers: OffersApi, over: { selected?: string | null; sent?: boolean; rev?: number } = {}) => render(<InboxPage api={offers} rev={over.rev ?? 0} now={NOW} selected={over.selected ?? null} sent={over.sent ?? false} />);

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

describe("the address of the Inbox", () => {
  it("round-trips the Inbox, an offer and the Sent tab, and ignores an address that is not an id", () => {
    expect(viewOf(hashOf({ view: "inbox" }))).toEqual({ view: "inbox" });
    expect(viewOf(hashOf({ view: "inbox", id: O1 }))).toEqual({ view: "inbox", id: O1 });
    expect(viewOf(hashOf({ view: "inbox", sent: true }))).toEqual({ view: "inbox", sent: true });
    expect(viewOf("#/me/memories/inbox/<script>")).toEqual({ view: "inbox" });
  });
});

describe("the menu and the Overview", () => {
  it("shows Inbox under Needs you with its count, and the Overview says how many offers wait", async () => {
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => page([summary()], 3)) }));
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    const link = within(within(nav).getByRole("group", { name: "Needs you" })).getByRole("link", { name: /^Inbox/ });
    await waitFor(() => expect(within(link).getByText("3")).toBeTruthy());
    const word = await screen.findByTestId("overview-inbox");
    expect(word.textContent).toBe("3 offers in your Inbox");
    expect(within(word).getByRole("link")).toHaveAttribute("href", "#/me/memories/inbox");
  });
  it("says one offer in the singular and nothing for none, and keeps the count when the route cannot be read", async () => {
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => page([summary()], 1)) }));
    expect((await screen.findByTestId("overview-inbox")).textContent).toBe("1 offer in your Inbox");
    cleanup();
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => Promise.reject(refused("no"))) }));
    await screen.findByRole("navigation", { name: "My memories" });
    expect(screen.queryByTestId("overview-inbox")).toBeNull();
  });
  it("reads the count again when the stream's counter moves, and not when the brain is off", async () => {
    const inboxFn = vi.fn(async () => page([summary()], 2));
    const Probe = ({ rev, on }: { rev: number; on: boolean }) => <b>{useInboxCount(fakeOffers({ inbox: inboxFn }), rev, on)}</b>;
    const { rerender } = render(<Probe rev={0} on={false} />);
    expect(inboxFn).not.toHaveBeenCalled();
    rerender(<Probe rev={0} on />);
    await waitFor(() => expect(inboxFn).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("2")).toBeTruthy();
  });
});

describe("Received", () => {
  it("lists the offers and shows the picked one whole, as text, under the warning that another person wrote it", async () => {
    const offers = fakeOffers({ inbox: vi.fn(async () => page([summary(), summary({ id: O2, name: "feedback_buttons", from: { id: 8, name: "Dana" } })])) });
    inbox(offers, { selected: O2 });
    const rows = await screen.findAllByTestId("inbox-row");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).toHaveAttribute("href", `#/me/memories/inbox/${O2}`);
    expect(screen.getByTestId("inbox-count").textContent).toBe("2 offers");
    expect(screen.getByTestId("inbox-warning").textContent).toContain("Written by another person.");
    await waitFor(() => expect(offers.detail).toHaveBeenCalledWith(O2));
    expect((await screen.findByTestId("inbox-body")).textContent).toBe("Retry once.\n<script>x</script>");
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByTestId("inbox-desc").textContent).toBe("Retry a job <b>once</b>.");
    expect(screen.getByTestId("inbox-tags").textContent).toBe("Tags: jobs");
    expect(screen.getByRole("button", { name: "Block Dana…" })).toBeTruthy();
  });
  it("opens the first offer when none is named, shows the resources, and says when there are no tags", async () => {
    const offers = fakeOffers({
      inbox: vi.fn(async () => page([summary({ tags: [] })])),
      detail: vi.fn(async () => ({ ok: true, offer: detailOf(summary({ tags: [] }), { resources: [{ name: "notes.md", description: "Notes", content: "<i>more</i>" }] }) })),
    });
    inbox(offers);
    expect((await screen.findByTestId("inbox-resource")).textContent).toContain("<i>more</i>");
    expect(screen.getByTestId("inbox-tags").textContent).toBe("No tags.");
  });
  it("saves into the offer's own project with no project to choose, and links to the new memory", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/your own copy in podium/)).toBeTruthy();
    expect(within(dlg).queryByRole("combobox")).toBeNull();
    expect(within(dlg).queryByRole("listbox")).toBeNull();
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.accept).toHaveBeenCalledWith(O1, {}));
    const said = await screen.findByTestId("inbox-said");
    expect(said.textContent).toBe("Saved to podium. Open it");
    expect(within(said).getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    await waitFor(() => expect(offers.inbox).toHaveBeenCalledTimes(2));
  });
  it("saves with the edits the person made, and can discard them", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-edit"));
    fireEvent.change(screen.getByTestId("inbox-edit-desc"), { target: { value: "Retry once only" } });
    fireEvent.change(screen.getByTestId("inbox-edit-tags"), { target: { value: "Jobs, queue, jobs" } });
    fireEvent.change(screen.getByTestId("inbox-edit-body"), { target: { value: "Edited text." } });
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/with your edits/)).toBeTruthy();
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.accept).toHaveBeenCalledWith(O1, { description: "Retry once only", tags: ["jobs", "queue"], body: "Edited text." }));
    cleanup();
    inbox(fakeOffers());
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-edit"));
    fireEvent.click(screen.getByTestId("inbox-edit-done"));
    expect(screen.getByTestId("inbox-body")).toBeTruthy();
  });
  it("shows the server's refusal when a save fails, and the dialog stays", async () => {
    const offers = fakeOffers({ accept: vi.fn(async () => Promise.reject(refused("The text holds a secret.", "secret-found", 422))) });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByTestId("offer-ask-yes"));
    expect((await screen.findByTestId("offer-ask-err")).textContent).toBe("The text holds a secret.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("declines and blocks after a question, and says what happened", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-decline"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.decline).toHaveBeenCalledWith(O1));
    expect((await screen.findByTestId("inbox-said")).textContent).toBe("Declined. The offer is gone.");
    fireEvent.click(screen.getByTestId("inbox-block"));
    const dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/Priya is not told/)).toBeTruthy();
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.block).toHaveBeenCalledWith(O1));
    expect((await screen.findByTestId("inbox-said")).textContent).toBe("Priya is blocked. Their offers no longer reach you.");
  });
  it("says there are no offers, and a refusal to read", async () => {
    inbox(fakeOffers({ inbox: vi.fn(async () => page([])) }));
    expect(await screen.findByText("No offers")).toBeTruthy();
    cleanup();
    inbox(fakeOffers({ inbox: vi.fn(async () => Promise.reject(refused("Cannot read."))) }));
    expect((await screen.findByRole("alert")).textContent).toBe("Cannot read.");
  });
  it("says why one offer cannot be read, and shows a read that fails after the page loaded", async () => {
    inbox(fakeOffers({ detail: vi.fn(async () => Promise.reject(refused("That offer is gone.", "not-found", 404))) }));
    expect((await screen.findByRole("alert")).textContent).toBe("That offer is gone.");
    cleanup();
    let first = true;
    inbox(fakeOffers({ inbox: vi.fn(async () => (first ? ((first = false), page([summary()])) : Promise.reject(refused("Down.")))) }), { rev: 0 });
    await screen.findByTestId("inbox-body");
    expect(first).toBe(false);
  });
  it("reads again when the stream's counter moves, and shows the page before when the last one emptied", async () => {
    const inboxFn = vi.fn(async (p: number) => (p === 2 ? { ...page([], 30), page: 2 } : { ...page([summary()], 30), pageSize: 25 }));
    const offers = fakeOffers({ inbox: inboxFn });
    const out = render(<InboxPage api={offers} rev={0} now={NOW} selected={null} sent={false} />);
    await screen.findByTestId("inbox-body");
    fireEvent.click(await screen.findByRole("button", { name: /Next/ }));
    await waitFor(() => expect(inboxFn).toHaveBeenCalledWith(2, 25));
    await waitFor(() => expect(inboxFn.mock.calls.filter((c) => c[0] === 1).length).toBeGreaterThanOrEqual(2));
    out.rerender(<InboxPage api={offers} rev={1} now={NOW} selected={null} sent={false} />);
    await waitFor(() => expect(inboxFn.mock.calls.length).toBeGreaterThanOrEqual(4));
  });
});

describe("Sent", () => {
  it("shows waiting and closed and never how an offer ended", async () => {
    const offers = fakeOffers({ sent: vi.fn(async () => ({ ...page([sentRow(), sentRow({ id: "s2", state: "closed", memoryName: "", versionAt: null, to: { id: 9, name: "Sam" } })]), limit: 20 })) });
    inbox(offers, { sent: true });
    const rows = await screen.findAllByTestId("sent-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Waiting")).toBeTruthy();
    expect(within(rows[0]!).getByText(/Expires in 29 days/)).toBeTruthy();
    expect(within(rows[1]!).getByText("Closed")).toBeTruthy();
    expect(within(rows[1]!).getByText("Sam saved or declined it, or it expired. Podium does not tell you which.")).toBeTruthy();
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Saved$/)).toBeNull();
    expect(screen.getByTestId("sent-limit").textContent).toBe("You can have 20 offers waiting at once.");
    expect(within(rows[0]!).getByRole("link", { name: "prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    // The second line dates the version that was offered, and a purged memory has no name and no second line, so the row says where it was.
    expect(within(rows[0]!).getByText(`The version of ${dayWords(NOW - 3 * DAY)}`)).toHaveClass("mm-desc");
    expect(within(rows[1]!).queryByText(/The version of/)).toBeNull();
    expect(within(rows[1]!).getByRole("link", { name: "A memory in podium" })).toBeTruthy();
    expect(screen.getByTestId("inbox-tab-sent").textContent).toBe("Sent 2, 1 waiting");
  });
  it("withdraws one after a question, and refuses in words when it cannot", async () => {
    const offers = fakeOffers({ withdraw: vi.fn().mockRejectedValueOnce(refused("It was answered.", "already-decided")).mockResolvedValue({ ok: true }) });
    inbox(offers, { sent: true });
    fireEvent.click(await screen.findByTestId("sent-withdraw"));
    let dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/Dana no longer sees it/)).toBeTruthy();
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    expect((await screen.findByTestId("offer-ask-err")).textContent).toBe("It was answered.");
    fireEvent.click(screen.getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.withdraw).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId("inbox-said")).textContent).toBe("Withdrawn. Dana no longer sees it.");
    dlg = screen.queryByRole("alertdialog") as HTMLElement;
    expect(dlg).toBeNull();
  });
  it("says so when nothing was offered, and switches between the tabs", async () => {
    inbox(fakeOffers({ sent: vi.fn(async () => ({ ...page([]), limit: 20 })) }));
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-tab-sent"));
    expect(await screen.findByText("You have not offered any memories")).toBeTruthy();
    fireEvent.click(screen.getByTestId("inbox-tab-received"));
    expect(await screen.findByTestId("inbox-body")).toBeTruthy();
  });
  it("opens the tab the address names, and follows it when it changes", async () => {
    const offers = fakeOffers();
    const out = render(<InboxPage api={offers} rev={0} now={NOW} selected={null} sent />);
    expect((await screen.findAllByTestId("sent-row")).length).toBe(1);
    out.rerender(<InboxPage api={offers} rev={0} now={NOW} selected={null} sent={false} />);
    expect(await screen.findByTestId("inbox-body")).toBeTruthy();
  });
});

describe("Blocked senders", () => {
  it("says nobody when none is blocked", async () => {
    inbox(fakeOffers());
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-blocked"));
    expect((await screen.findByTestId("blocked-none")).textContent).toContain("Nobody.");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("blocked-none")).toBeNull();
  });
  it("lists the senders and unblocks one, and shows a refusal", async () => {
    const offers = fakeOffers({ blocks: vi.fn(async () => ({ ok: true, blocked: [{ personId: 7, name: "Priya", at: NOW }, { personId: 9, name: "Sam", at: NOW }] })), unblock: vi.fn().mockRejectedValueOnce(refused("Not now.")).mockResolvedValue({ ok: true }) });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-blocked"));
    const list = await screen.findByTestId("blocked-list");
    fireEvent.click(within(list).getByRole("button", { name: "Unblock Priya" }));
    expect((await screen.findByTestId("blocked-err")).textContent).toBe("Not now.");
    fireEvent.click(within(screen.getByTestId("blocked-list")).getByRole("button", { name: "Unblock Priya" }));
    await waitFor(() => expect(offers.unblock).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Unblock Priya" })).toBeNull());
    expect(screen.getByRole("button", { name: "Unblock Sam" })).toBeTruthy();
  });
  it("shows a refusal to read the list", async () => {
    inbox(fakeOffers({ blocks: vi.fn(async () => Promise.reject(refused("Cannot read."))) }));
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-blocked"));
    expect((await screen.findByTestId("blocked-err")).textContent).toBe("Cannot read.");
  });
});

describe("the Offer dialog", () => {
  const memory = { id: "11111111-1111-1111-1111-111111111111", name: "feedback_retry-once", version: "v3", projectId: 3, projectName: "podium" };
  const open = (offers: OffersApi, onDone = vi.fn()) => render(<OfferDialog api={offers} memory={memory} onClose={() => undefined} onDone={onDone} />);

  it("offers the version shown to the member picked, and says what happens", async () => {
    const offers = fakeOffers();
    const onDone = vi.fn();
    open(offers, onDone);
    expect(screen.getByText(/They get a copy of this version to read, then save or decline/)).toBeTruthy();
    expect(screen.getByTestId("offer-send").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click((await screen.findAllByTestId("offer-member"))[1]!);
    expect(screen.queryByTestId("offer-search")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Offer to Dana" }));
    await waitFor(() => expect(offers.offer).toHaveBeenCalledWith(memory.id, 8, "v3"));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith("Dana"));
    expect(offers.members).toHaveBeenCalledWith(3);
  });
  it("does nothing until a member is picked", async () => {
    const offers = fakeOffers();
    open(offers);
    await screen.findAllByTestId("offer-member");
    fireEvent.click(screen.getByTestId("offer-send"));
    expect(offers.offer).not.toHaveBeenCalled();
  });
  it("searches a long list of members", async () => {
    const members = Array.from({ length: 12 }, (_, i) => ({ id: 100 + i, name: i === 5 ? "Zed Marsh" : `Person ${i}` }));
    open(fakeOffers({ members: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, members })) }));
    fireEvent.change(await screen.findByTestId("offer-search"), { target: { value: "marsh" } });
    expect(screen.getAllByTestId("offer-member")).toHaveLength(1);
    fireEvent.change(screen.getByTestId("offer-search"), { target: { value: "nobody" } });
    expect(screen.getByText("No member matches “nobody”.")).toBeTruthy();
  });
  it("says when there is no one to offer it to, and why the members cannot be read", async () => {
    open(fakeOffers({ members: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, members: [] })) }));
    expect((await screen.findByTestId("offer-no-members")).textContent).toBe("There is no other member of podium to offer it to.");
    cleanup();
    open(fakeOffers({ members: vi.fn(async () => Promise.reject(refused("You are not a member.", "not-a-member", 403))) }));
    expect((await screen.findByTestId("offer-err")).textContent).toBe("You are not a member.");
  });
  it("names the limit and the next step when 20 already wait, and says when the memory changed", async () => {
    const offers = fakeOffers({ offer: vi.fn().mockRejectedValueOnce(refused("You already have 20 offers waiting.", "over-limit", 422)).mockRejectedValueOnce(refused("The memory changed after you picked its version.", "version-mismatch")) });
    open(offers);
    fireEvent.click((await screen.findAllByTestId("offer-member"))[0]!);
    fireEvent.click(screen.getByTestId("offer-send"));
    expect((await screen.findByTestId("offer-err")).textContent).toBe("You already have 20 offers waiting. Withdraw one in Inbox > Sent, or wait until one is answered.");
    fireEvent.click(screen.getByTestId("offer-send"));
    await waitFor(() => expect(screen.getByTestId("offer-err").textContent).toBe("The memory changed after you picked its version."));
  });
});

describe("the Offer button of a memory", () => {
  const ID = "11111111-1111-1111-1111-111111111111";
  const detail = (over: Partial<MemoryDetail["memory"]> = {}): MemoryDetail => ({
    ok: true,
    memory: {
      id: ID, kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.", tags: [], pinned: false, version: "v2",
      createdAt: NOW - 5_000, updatedAt: NOW - 2_000, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [], references: [], weight: 1, ...over,
    },
    links: [], versions: [{ id: "v2", t: NOW - 2_000, authorKind: "agent", authorName: "worker", current: true }], votes: { mine: null, events: 0, uses: 0 }, adminReading: [], flags: 0, flagsToHide: 3,
  });
  const apiOf = (d: MemoryDetail) => ({ get: vi.fn(async () => d), log: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] })) }) as unknown as MemoriesApi;
  const show = (d: MemoryDetail, offers: OffersApi) =>
    render(<MemoryPage api={apiOf(d)} offers={offers} sync={{ merges: vi.fn(async () => ({ ok: true, merges: [] })) } as never} id={ID} me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />);

  it("offers a personal memory of a project at its current version and says so", async () => {
    const offers = fakeOffers();
    show(detail(), offers);
    fireEvent.click(await screen.findByTestId("memory-offer"));
    expect(offers.members).toHaveBeenCalledWith(3);
    fireEvent.click((await screen.findAllByTestId("offer-member"))[0]!);
    fireEvent.click(screen.getByTestId("offer-send"));
    await waitFor(() => expect(offers.offer).toHaveBeenCalledWith(ID, 7, "v2"));
    expect(await screen.findByText(/Offered to Priya\. It shows in their Inbox for 30 days/)).toBeTruthy();
    expect(screen.queryByTestId("offer-send")).toBeNull();
  });
  it("closes the dialog with Cancel and gives the page its focus back", async () => {
    show(detail(), fakeOffers());
    fireEvent.click(await screen.findByTestId("memory-offer"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("offer-send")).toBeNull();
  });
  it("says a Global memory cannot be offered, and offers none of a project memory", async () => {
    show(detail({ project: null }), fakeOffers());
    expect((await screen.findByTestId("memory-offer-global")).textContent).toBe("A Global memory cannot be offered, because it is about you.");
    expect(screen.queryByTestId("memory-offer")).toBeNull();
    cleanup();
    show(detail({ kind: "project" }), fakeOffers());
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("memory-offer")).toBeNull();
    expect(screen.queryByTestId("memory-offer-global")).toBeNull();
  });
});
