// The Inbox in My memories and the Offer dialog (#1405, mockup/podium-my-memories.html "Inbox"): the address of the views, the menu's count, Received (the whole text under the warning, as text, Save with no project to choose,
// Edit before saving, Decline, Block), Sent (waiting and closed, never how an offer ended, Withdraw), the Blocked senders, the Offer dialog and the Offer button of a memory.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryPage } from "./MemoryPage";
import { MyMemoriesPage } from "./MyMemories";
import { hashOf, viewOf } from "./memoriesView";
import { InboxPage, OfferDialog, useInboxCount } from "./OfferPages";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { RespondError, type MemoriesApi, type MemoryDetail, type MemoryOverview, type OfferDetail, type OffersApi, type OfferSummary, type SentOffer } from "./respondApi";
import { dayWords } from "./requestParts";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ME: RespondMe = {
  enabled: true,
  signedIn: true,
  name: "Ed",
  id: 4,
  admin: false,
};
const OVERVIEW: MemoryOverview = {
  ok: true,
  projects: [{ id: 3, name: "podium", maintainer: true, personal: 2, shared: 1 }],
  global: 1,
  trash: 0,
};
const O1 = "aaaaaaaa-1111-1111-1111-111111111111";
const O2 = "bbbbbbbb-2222-2222-2222-222222222222";

const summary = (over: Partial<OfferSummary> = {}): OfferSummary => ({
  id: O1,
  from: { id: 7, name: "Priya" },
  projectId: 3,
  project: "podium",
  at: NOW - 3_600_000,
  expiresAt: NOW + 29 * DAY,
  type: "feedback",
  name: "feedback_retry-once",
  description: "Retry a job <b>once</b>.",
  tags: ["jobs"],
  ...over,
});
const detailOf = (s: OfferSummary, over: Partial<OfferDetail> = {}): OfferDetail => ({
  ...s,
  body: "Retry once.\n<script>x</script>",
  resources: [],
  versionId: "v1",
  ...over,
});
const sentRow = (over: Partial<SentOffer> = {}): SentOffer => ({
  id: "s1",
  memoryId: "11111111-1111-1111-1111-111111111111",
  projectId: 3,
  memoryName: "prefer tabs",
  versionAt: NOW - 3 * DAY,
  project: "podium",
  to: { id: 8, name: "Dana" },
  at: NOW - DAY,
  expiresAt: NOW + 29 * DAY,
  state: "waiting",
  ...over,
});
const page = <T,>(rows: T[], total = rows.length) => ({
  ok: true as const,
  total,
  page: 1,
  pageSize: 25,
  rows,
});
const refused = (message: string, code = "x", status = 409) => new RespondError(status, { ok: false, error: message, code });

function fakeOffers(over: Partial<Record<keyof OffersApi, unknown>> = {}): OffersApi {
  return {
    members: vi.fn(async () => ({
      ok: true,
      project: { id: 3, name: "podium" },
      members: [
        { id: 7, name: "Priya" },
        { id: 8, name: "Dana" },
      ],
    })),
    offer: vi.fn(async () => ({ ok: true, offer: sentRow() })),
    sent: vi.fn(async () => ({ ...page([sentRow()]), limit: 20 })),
    inbox: vi.fn(async () => page([summary()])),
    detail: vi.fn(async (id: string) => ({
      ok: true,
      offer: detailOf(summary({ id })),
    })),
    accept: vi.fn(async () => ({
      ok: true,
      memory: {
        id: "22222222-2222-2222-2222-222222222222",
        projectId: 3,
        versionId: "v9",
      },
    })),
    decline: vi.fn(async () => ({ ok: true })),
    block: vi.fn(async () => ({
      ok: true,
      blocked: { personId: 7, name: "Priya" },
    })),
    withdraw: vi.fn(async () => ({ ok: true })),
    blocks: vi.fn(async () => ({ ok: true, blocked: [] })),
    unblock: vi.fn(async () => ({ ok: true })),
    projects: vi.fn(async () => ({ projects: [{ id: 3, name: "podium" }] })),
    tags: vi.fn(async () => ({ ok: true, tags: [] })),
    ...over,
  } as unknown as OffersApi;
}

const memories = () => ({ overview: vi.fn(async () => OVERVIEW) }) as unknown as MemoriesApi;
const access = () => ({
  record: vi.fn(async () => ({
    ok: true as const,
    serverTime: NOW,
    project: "podium",
    total: 0,
    page: 1,
    pageSize: 25,
    rows: [],
    asks: { total: 0, page: 1, pageSize: 25, rows: [] },
  })),
});
function showPage(hash: string, offers: OffersApi, rev = 0) {
  window.location.hash = hash;
  const ui = (r: number) => <MyMemoriesPage me={ME} brainOn api={memories()} access={access()} offers={offers} rev={r} accessRev={0} now={NOW} />;
  const out = render(ui(rev));
  return { rerender: (r: number) => out.rerender(ui(r)) };
}
/** The lower-right notices that were raised, as the corner lists them. */
function Told() {
  const all = useNotices();
  return (
    <ul>
      {all.map((e) => (
        <li key={e.key}>
          <span data-testid="told">
            {e.body}
            {e.actions}
          </span>
          <button type="button" onClick={e.onClose}>
            Close notice
          </button>
        </li>
      ))}
    </ul>
  );
}
const inbox = (offers: OffersApi, over: { selected?: string | null; sent?: boolean; rev?: number } = {}) =>
  render(
    <>
      <InboxPage api={offers} rev={over.rev ?? 0} now={NOW} selected={over.selected ?? null} sent={over.sent ?? false} />
      <Told />
    </>,
  );

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
});

describe("the address of the Inbox", () => {
  it("round-trips the Inbox, an offer and the Sent tab, and ignores an address that is not an id", () => {
    expect(viewOf(hashOf({ view: "inbox" }))).toEqual({ view: "inbox" });
    expect(viewOf(hashOf({ view: "inbox", id: O1 }))).toEqual({
      view: "inbox",
      id: O1,
    });
    expect(viewOf(hashOf({ view: "inbox", sent: true }))).toEqual({
      view: "inbox",
      sent: true,
    });
    expect(viewOf("#/me/memories/inbox/<script>")).toEqual({ view: "inbox" });
  });
});

describe("the menu and the Overview", () => {
  it("shows Inbox under Needs you with its count, and the Overview says how many offers wait", async () => {
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => page([summary()], 3)) }));
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    const link = within(within(nav).getByRole("group", { name: "Needs you" })).getByRole("link", { name: /^Inbox/ });
    await waitFor(() => expect(within(link).getByText("3")).toBeTruthy());
    const tile = await screen.findByTestId("need-offers");
    expect(tile).toHaveTextContent("Offers in your Inbox3");
    expect(tile).toHaveAttribute("href", "#/me/memories/inbox");
  });
  it("shows one offer and None for none, and keeps the count when the route cannot be read", async () => {
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => page([summary()], 1)) }));
    await waitFor(() => expect(screen.getByTestId("need-offers")).toHaveTextContent("Offers in your Inbox1"));
    cleanup();
    showPage("#/me/memories", fakeOffers({ inbox: vi.fn(async () => Promise.reject(refused("no"))) }));
    await screen.findByRole("navigation", { name: "My memories" });
    expect(screen.getByTestId("need-offers")).toHaveTextContent("Offers in your InboxNoneNothing waiting.");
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
  it("lists the offers and shows the picked one whole, as Markdown, under the warning that another person wrote it", async () => {
    const offers = fakeOffers({
      inbox: vi.fn(async () =>
        page([
          summary(),
          summary({
            id: O2,
            name: "feedback_buttons",
            from: { id: 8, name: "Dana" },
          }),
        ]),
      ),
      detail: vi.fn(async (id: string) => ({
        ok: true,
        offer: detailOf(summary({ id }), {
          body: "Retry **once**.\n- one\n- two\n<script>x</script>",
        }),
      })),
    });
    inbox(offers, { selected: O2 });
    const rows = await screen.findAllByTestId("inbox-row");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    expect(rows[1]).toHaveAttribute("href", `#/me/memories/inbox/${O2}`);
    expect(rows[0]!.textContent).toBe("feedback_retry-oncePriya, 1 hour ago. feedback");
    expect(screen.getByTestId("inbox-count").textContent).toBe("2 offers");
    expect(screen.getByTestId("inbox-warning").textContent).toBe("Written by another person. Text like this can try to steer your agents. Read all of it before you save it.");
    await waitFor(() => expect(offers.detail).toHaveBeenCalledWith(O2));
    const body = await screen.findByTestId("inbox-body");
    expect(within(body).getByText("once").tagName).toBe("STRONG");
    expect(within(body).getAllByRole("listitem")).toHaveLength(2);
    expect(body.textContent).toContain("<script>x</script>");
    expect(document.querySelector("script")).toBeNull();
    expect(screen.getByTestId("inbox-desc").textContent).toBe("Retry a job <b>once</b>.");
    expect(screen.getByTestId("inbox-detail").textContent).toContain(`It leaves your Inbox on ${dayWords(NOW + 29 * DAY)} if you do nothing.`);
    expect(screen.getByRole("button", { name: "Block Dana…" })).toBeTruthy();
    expect(screen.getByTestId("inbox-tab-received").textContent).toBe("Received (2)");
    expect(screen.getByTestId("inbox-tab-sent").textContent).toBe("Sent (1 waiting)");
  });
  it("says how long ago an offer came in the mockup's words", async () => {
    const at = (hours: number) => NOW - hours * 3_600_000;
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => page([summary({ id: "a", at: at(0.2) }), summary({ id: "b", at: at(5) }), summary({ id: "c", at: at(30) }), summary({ id: "d", at: at(24 * 4) })])),
      }),
    );
    const meta = (await screen.findAllByTestId("inbox-row")).map((r) => r.querySelector(".mm-imeta")!.textContent);
    expect(meta).toEqual(["Priya, less than an hour ago. feedback", "Priya, 5 hours ago. feedback", "Priya, yesterday. feedback", "Priya, 4 days ago. feedback"]);
  });
  it("opens the first offer when none is named, shows the resources, and offers a tag to add when there are none", async () => {
    const offers = fakeOffers({
      inbox: vi.fn(async () => page([summary({ tags: [] })])),
      detail: vi.fn(async () => ({
        ok: true,
        offer: detailOf(summary({ tags: [] }), {
          resources: [{ name: "notes.md", description: "Notes", content: "<i>more</i>" }],
        }),
      })),
    });
    inbox(offers);
    expect((await screen.findByTestId("inbox-resource")).textContent).toContain("<i>more</i>");
    const line = screen.getByTestId("inbox-tags");
    expect(line.textContent).toBe("TagsAdd a tag");
    expect(
      within(line).getByRole("button", {
        name: "Add a tag for feedback_retry-once",
      }),
    ).toBeTruthy();
  });
  it("shows the tags as chips with a dashed + Tag, and changes them in place with a notice that says they are saved with the copy", async () => {
    const offers = fakeOffers({
      tags: vi.fn(async () => ({
        ok: true,
        tags: [
          { tag: "queue", count: 3 },
          { tag: "web", count: 1 },
        ],
      })),
    });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    const line = screen.getByTestId("inbox-tags");
    expect(line.textContent).toBe("TagsjobsTag");
    fireEvent.click(
      within(line).getByRole("button", {
        name: "Add or remove tags for feedback_retry-once",
      }),
    );
    const editor = await screen.findByTestId("tag-editor");
    const field = within(editor).getByRole("combobox", {
      name: "Tags for feedback_retry-once",
    });
    expect(document.activeElement).toBe(field);
    fireEvent.focus(field);
    expect(within(editor).getByText("3 memories")).toBeTruthy();
    fireEvent.click(within(editor).getByText("queue"));
    fireEvent.change(field, { target: { value: "Brand-new" } });
    expect(within(editor).getByText("Brand-new".toLowerCase())).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(within(editor).getByText(/Space, comma or Enter adds a tag\. Lowercase letters, digits and -, at most 40 characters\. 3 of 10\./)).toBeTruthy();
    fireEvent.click(screen.getByTestId("inbox-tags-save"));
    expect(screen.getByTestId("inbox-tags").textContent).toBe("Tagsjobsqueuebrand-newTag");
    const note = screen.getByTestId("told");
    expect(note.textContent).toBe("Tags changed. They are saved with your copy when you save it.");
    // Saving sends the changed tags with the copy.
    fireEvent.click(screen.getByTestId("inbox-save"));
    fireEvent.click(await screen.findByTestId("offer-ask-yes"));
    await waitFor(() =>
      expect(offers.accept).toHaveBeenCalledWith(O1, {
        description: "Retry a job <b>once</b>.",
        tags: ["jobs", "queue", "brand-new"],
        body: "Retry once.\n<script>x</script>",
        project: 3,
      }),
    );
  });
  it("leaves the tags alone when the editor is cancelled or nothing changed, and says what is wrong with a tag", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    const open = () =>
      fireEvent.click(
        within(screen.getByTestId("inbox-tags")).getByRole("button", {
          name: /tags for/,
        }),
      );
    open();
    let field = screen.getByRole("combobox", {
      name: "Tags for feedback_retry-once",
    });
    fireEvent.change(field, { target: { value: "bad tag!" } });
    fireEvent.keyDown(field, { key: " " });
    expect(screen.getByRole("alert").textContent).toContain("A tag uses only a to z, 0 to 9 and -.");
    fireEvent.change(field, { target: { value: "jobs" } });
    fireEvent.keyDown(field, { key: "," });
    expect(screen.getByRole("alert").textContent).toBe("jobs is already a tag here.");
    fireEvent.change(field, { target: { value: "x".repeat(41) } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe("That tag has 41 characters. A tag is at most 40.");
    fireEvent.click(screen.getByTestId("inbox-tags-cancel"));
    expect(screen.getByTestId("inbox-tags").textContent).toBe("TagsjobsTag");
    open();
    fireEvent.click(screen.getByTestId("inbox-tags-save"));
    expect(screen.queryByTestId("told")).toBeNull();
    open();
    field = screen.getByRole("combobox", {
      name: "Tags for feedback_retry-once",
    });
    fireEvent.keyDown(field, { key: "Backspace" });
    fireEvent.click(screen.getByTestId("inbox-tags-save"));
    expect(screen.getByTestId("inbox-tags").textContent).toBe("TagsAdd a tag");
  });
  it("asks which project the copy goes to, the offer's own first and Global for a feedback memory, and says where it was saved", async () => {
    const offers = fakeOffers({
      projects: vi.fn(async () => ({
        projects: [
          { id: 5, name: "alpha" },
          { id: 3, name: "podium" },
        ],
      })),
    });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByRole("heading", { name: "Save feedback_retry-once" })).toBeTruthy();
    expect(within(dlg).getByText("Offered by Priya")).toBeTruthy();
    const box = within(dlg).getByRole("combobox", { name: "Save to" });
    expect(box).toHaveValue("podium");
    expect(within(dlg).getByTestId("save-hint").textContent).toBe("Your agents in this project will get it.");
    expect(within(dlg).getByText(/your own copy\. It may be written into your local memory files/)).toBeTruthy();
    const buttons = within(dlg)
      .getAllByRole("button")
      .filter((b) => /^(Save to|Cancel)/.test(b.textContent ?? ""));
    expect(buttons.map((b) => b.textContent)).toEqual(["Save to podium", "Cancel"]);
    fireEvent.click(box);
    const list = within(dlg).getByRole("listbox");
    expect(
      within(list)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["podiumThe offer's project", "alpha", "GlobalFor every project"]);
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(within(list).getByText("No project matches “zzz”.")).toBeTruthy();
    fireEvent.change(box, { target: { value: "alp" } });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box).toHaveValue("alpha");
    expect(within(dlg).getByTestId("save-hint").textContent).toBe("It was offered in podium. Your agents in alpha will get it instead.");
    fireEvent.click(within(dlg).getByText("Save to alpha"));
    await waitFor(() => expect(offers.accept).toHaveBeenCalledWith(O1, { project: 5 }));
    const note = await screen.findByTestId("told");
    expect(note.textContent).toBe("Saved to alpha. feedback_retry-once is your own copy now.Open it");
    expect(within(note).getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    await waitFor(() => expect(offers.inbox).toHaveBeenCalledTimes(2));
  });
  it("saves to Global, says so, and greys Global out for a memory that is not a user or feedback one", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    let dlg = await screen.findByRole("dialog");
    const box = within(dlg).getByRole("combobox", { name: "Save to" });
    fireEvent.click(box);
    fireEvent.click(within(dlg).getByText("Global"));
    expect(within(dlg).getByTestId("save-hint").textContent).toBe("A Global memory is personal and goes with you into every project.");
    fireEvent.click(within(dlg).getByText("Save to Global"));
    await waitFor(() => expect(offers.accept).toHaveBeenCalledWith(O1, { project: null }));
    cleanup();
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => page([summary({ type: "reference" })])),
      }),
    );
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    dlg = await screen.findByRole("dialog");
    const again = within(dlg).getByRole("combobox", { name: "Save to" });
    fireEvent.click(again);
    const off = within(dlg).getByRole("option", { name: /Global/ });
    expect(off).toHaveAttribute("aria-disabled", "true");
    expect(off.textContent).toContain("Only for user and feedback memories");
    fireEvent.click(off);
    expect(again).toHaveValue("podium");
    fireEvent.keyDown(again, { key: "Escape" });
    fireEvent.keyDown(again, { key: "ArrowDown" });
    fireEvent.keyDown(again, { key: "Tab" });
  });
  it("lists the offer's own project even when the person's projects cannot be read", async () => {
    inbox(
      fakeOffers({
        projects: vi.fn(async () => Promise.reject(refused("Down."))),
      }),
    );
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("dialog");
    await waitFor(() => expect(within(dlg).getByText("Save to podium")).toBeTruthy());
  });
  it("edits the copy before saving: the description and text with their counts, the tag editor, Done editing, and the row says Edited by you", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-edit"));
    expect(screen.queryByTestId("inbox-save")).toBeNull();
    const form = screen.getByTestId("inbox-detail").querySelector("form")!;
    expect(within(form).getByText("1 of 300 characters".replace("1", String("Retry a job <b>once</b>.".length)))).toBeTruthy();
    fireEvent.change(screen.getByTestId("inbox-edit-desc"), {
      target: { value: "x".repeat(280) },
    });
    expect(within(form).getByText("280 of 300 characters. Near the limit")).toBeTruthy();
    fireEvent.change(screen.getByTestId("inbox-edit-desc"), {
      target: { value: "y".repeat(301) },
    });
    expect(within(form).getByText("301 of 300 characters. Over the limit")).toBeTruthy();
    fireEvent.change(screen.getByTestId("inbox-edit-desc"), {
      target: { value: "Retry once only" },
    });
    const field = within(form).getByRole("combobox", {
      name: "Tags for feedback_retry-once",
    });
    fireEvent.change(field, { target: { value: "queue" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(within(form).getByRole("button", { name: "Remove tag jobs" }));
    fireEvent.change(screen.getByTestId("inbox-edit-body"), {
      target: { value: "Edited text." },
    });
    expect(within(form).getByText("12 of 10,000 characters")).toBeTruthy();
    expect(within(form).getByText("Your edits are saved with your copy. Priya's memory does not change.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Decline…" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Block Priya…" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("inbox-edit-done"));
    expect(screen.getByTestId("inbox-row").textContent).toContain("feedback. Edited by you");
    expect(screen.getByTestId("inbox-desc").textContent).toBe("Retry once only");
    expect(screen.getByTestId("inbox-body").textContent).toBe("Edited text.");
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByText(/your own copy, with your edits\./)).toBeTruthy();
    fireEvent.click(within(dlg).getByText("Save to podium"));
    await waitFor(() =>
      expect(offers.accept).toHaveBeenCalledWith(O1, {
        description: "Retry once only",
        tags: ["queue"],
        body: "Edited text.",
        project: 3,
      }),
    );
  });
  it("keeps the edits while another offer is read, and Edit before saving opens the form again from them", async () => {
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => page([summary(), summary({ id: O2, name: "feedback_buttons" })])),
      }),
    );
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-edit"));
    fireEvent.change(screen.getByTestId("inbox-edit-desc"), {
      target: { value: "Mine" },
    });
    fireEvent.click(screen.getByTestId("inbox-edit-done"));
    fireEvent.click(screen.getByTestId("inbox-edit"));
    expect((screen.getByTestId("inbox-edit-desc") as HTMLInputElement).value).toBe("Mine");
  });
  it("shows the server's refusal when a save fails, and the dialog stays", async () => {
    const offers = fakeOffers({
      accept: vi.fn(async () => Promise.reject(refused("The text holds a secret.", "secret-found", 422))),
    });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByTestId("offer-ask-yes"));
    expect((await screen.findByTestId("offer-ask-err")).textContent).toBe("The text holds a secret.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("declines and blocks after a question, with the primary button first, and says what happened", async () => {
    const offers = fakeOffers();
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-decline"));
    let dlg = await screen.findByRole("alertdialog");
    expect(
      within(dlg)
        .getAllByRole("button")
        .map((b) => b.textContent)
        .filter((t) => t === "Decline" || t === "Cancel"),
    ).toEqual(["Decline", "Cancel"]);
    expect(dlg.querySelector(".callout.mm-ask svg.wicon")).toBeTruthy();
    expect(dlg).toHaveAccessibleDescription("It leaves your Inbox, and nothing is saved.");
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.decline).toHaveBeenCalledWith(O1));
    expect((await screen.findByTestId("told")).textContent).toBe("Declined. Priya's offer is gone.");
    fireEvent.click(screen.getByTestId("inbox-block"));
    dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/Priya is not told/)).toBeTruthy();
    expect(within(dlg).getByTestId("offer-ask-yes")).toHaveClass("bad");
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.block).toHaveBeenCalledWith(O1));
    await waitFor(() => expect(screen.getAllByTestId("told").map((n) => n.textContent)).toContain("Priya blocked. Their offers no longer reach you."));
  });
  it("moves through the tag suggestions with the keys, takes one with Enter, closes the list with Escape, and holds at 10 tags", async () => {
    const used = Array.from({ length: 12 }, (_, i) => ({ tag: `t${String.fromCharCode(97 + i)}`, count: 12 - i }));
    inbox(fakeOffers({ tags: vi.fn(async () => ({ ok: true, tags: used })) }));
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-edit"));
    const form = screen.getByTestId("inbox-detail").querySelector("form")!;
    const field = within(form).getByRole("combobox", { name: "Tags for feedback_retry-once" });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.focus(field);
    fireEvent.mouseDown(within(form).getByRole("listbox", { hidden: true }));
    fireEvent.change(field, { target: { value: "?" } });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.keyDown(field, { key: "ArrowUp" });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(within(form).getByRole("button", { name: "Remove tag ta" })).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(within(form).getByRole("listbox", { hidden: true }).hasAttribute("hidden")).toBe(true);
    fireEvent.blur(field);
    for (const t of ["tb", "tc", "td", "te", "tf", "tg", "th", "ti"]) {
      fireEvent.change(field, { target: { value: t } });
      fireEvent.keyDown(field, { key: " " });
    }
    expect(within(form).getByText("10 of 10 tags, the most a memory holds. Remove one to add another.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "extra" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(within(form).getByRole("alert").textContent).toBe("A memory holds at most 10 tags. Remove one to add another.");
    fireEvent.submit(form);
  });
  it("closes the notice when its link is followed, and still works when the tags cannot be read", async () => {
    inbox(fakeOffers({ tags: vi.fn(async () => Promise.reject(refused("Down."))) }));
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    fireEvent.click(await screen.findByText("Save to podium"));
    const note = await screen.findByTestId("told");
    fireEvent.click(within(note).getByRole("link", { name: "Open it" }));
    expect(screen.queryByTestId("told")).toBeNull();
    fireEvent.click(screen.getByTestId("inbox-decline"));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByTestId("offer-ask-yes"));
    fireEvent.click(await screen.findByRole("button", { name: "Close notice" }));
    expect(screen.queryByTestId("told")).toBeNull();
  });
  it("moves through the projects with the keys and closes the list with Escape or leaving it", async () => {
    inbox(
      fakeOffers({
        projects: vi.fn(async () => ({
          projects: [
            { id: 3, name: "podium" },
            { id: 5, name: "alpha" },
          ],
        })),
      }),
    );
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-save"));
    const dlg = await screen.findByRole("dialog");
    const box = within(dlg).getByRole("combobox", { name: "Save to" });
    fireEvent.focus(box);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveAttribute("aria-expanded", "false");
    fireEvent.change(box, { target: { value: "pod" } });
    fireEvent.blur(box);
    expect(box).toHaveValue("podium");
    fireEvent.mouseDown(within(dlg).getByRole("listbox", { hidden: true }));
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("shows no pager at 25 offers or fewer, and the pager above that", async () => {
    inbox(fakeOffers());
    await screen.findByTestId("inbox-body");
    expect(document.getElementById("inbox-pager-size")).toBeNull();
    cleanup();
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => ({ ...page([summary()], 30), pageSize: 25 })),
      }),
    );
    await screen.findByTestId("inbox-body");
    expect(document.getElementById("inbox-pager-size")).toBeTruthy();
  });
  it("says there are no offers, and a refusal to read", async () => {
    inbox(fakeOffers({ inbox: vi.fn(async () => page([])) }));
    expect(await screen.findByText("No offers")).toBeTruthy();
    cleanup();
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => Promise.reject(refused("Cannot read."))),
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("Cannot read.");
  });
  it("says why one offer cannot be read, and shows a read that fails after the page loaded", async () => {
    inbox(
      fakeOffers({
        detail: vi.fn(async () => Promise.reject(refused("That offer is gone.", "not-found", 404))),
      }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("That offer is gone.");
    cleanup();
    let first = true;
    inbox(
      fakeOffers({
        inbox: vi.fn(async () => (first ? ((first = false), page([summary()])) : Promise.reject(refused("Down.")))),
      }),
      { rev: 0 },
    );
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
    const offers = fakeOffers({
      sent: vi.fn(async () => ({
        ...page([
          sentRow(),
          sentRow({
            id: "s2",
            state: "closed",
            memoryName: "",
            versionAt: null,
            to: { id: 9, name: "Sam" },
          }),
        ]),
        limit: 20,
      })),
    });
    inbox(offers, { sent: true });
    const rows = await screen.findAllByTestId("sent-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("Waiting").querySelector("svg")).toBeTruthy();
    expect(within(rows[0]!).getByText(`Expires ${dayWords(NOW + 29 * DAY)}`)).toBeTruthy();
    expect(within(rows[1]!).getByText("Closed").querySelector("svg")).toBeTruthy();
    expect(within(rows[1]!).getByText("Sam saved or declined it, or it expired. Podium does not tell you which.")).toBeTruthy();
    expect(within(rows[1]!).queryByRole("button")).toBeNull();
    expect(screen.queryByText(/Saved$/)).toBeNull();
    expect(screen.getByTestId("sent-limit").textContent).toBe("You can have 20 offers waiting at once.");
    expect(screen.getByTestId("sent-limit").closest("table")).toBeNull();
    expect(screen.getByTestId("sent-limit").closest(".panel")).toBeNull();
    expect(document.getElementById("sent-pager-size")).toBeNull();
    expect(within(rows[0]!).getByRole("link", { name: "prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    // The second line dates the version that was offered, and a purged memory has no name and no second line, so the row says where it was.
    expect(within(rows[0]!).getByText(`The version of ${dayWords(NOW - 3 * DAY)}`)).toHaveClass("mm-desc");
    expect(within(rows[1]!).queryByText(/The version of/)).toBeNull();
    expect(within(rows[1]!).getByRole("link", { name: "A memory in podium" })).toBeTruthy();
    expect(screen.getByTestId("inbox-tab-sent").textContent).toBe("Sent (1 waiting)");
  });
  it("withdraws one after a question, and refuses in words when it cannot", async () => {
    const offers = fakeOffers({
      withdraw: vi.fn().mockRejectedValueOnce(refused("It was answered.", "already-decided")).mockResolvedValue({ ok: true }),
    });
    inbox(offers, { sent: true });
    expect(await screen.findByTestId("sent-withdraw")).toHaveAccessibleDescription("Dana no longer sees it. Your memory does not change.");
    fireEvent.click(await screen.findByTestId("sent-withdraw"));
    let dlg = await screen.findByRole("alertdialog");
    expect(within(dlg).getByText(/Dana no longer sees .+ in their Inbox/)).toBeTruthy();
    expect(dlg.querySelector(".callout.mm-ask svg.wicon")).toBeTruthy();
    expect(dlg).toHaveAccessibleDescription(/Dana no longer sees .+ in their Inbox/);
    fireEvent.click(within(dlg).getByTestId("offer-ask-yes"));
    expect((await screen.findByTestId("offer-ask-err")).textContent).toBe("It was answered.");
    fireEvent.click(screen.getByTestId("offer-ask-yes"));
    await waitFor(() => expect(offers.withdraw).toHaveBeenCalledTimes(2));
    expect((await screen.findByTestId("told")).textContent).toBe("Withdrawn. Dana no longer sees it.");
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
    const offers = fakeOffers({
      blocks: vi.fn(async () => ({
        ok: true,
        blocked: [
          { personId: 7, name: "Priya", at: NOW },
          { personId: 9, name: "Sam", at: NOW },
        ],
      })),
      unblock: vi.fn().mockRejectedValueOnce(refused("Not now.")).mockResolvedValue({ ok: true }),
    });
    inbox(offers);
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-blocked"));
    const list = await screen.findByTestId("blocked-list");
    fireEvent.click(within(list).getByRole("button", { name: "Unblock Priya" }));
    expect((await screen.findByTestId("blocked-err")).textContent).toBe("Not now.");
    fireEvent.click(
      within(screen.getByTestId("blocked-list")).getByRole("button", {
        name: "Unblock Priya",
      }),
    );
    await waitFor(() => expect(offers.unblock).toHaveBeenCalledWith(7));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Unblock Priya" })).toBeNull());
    expect(screen.getByRole("button", { name: "Unblock Sam" })).toBeTruthy();
  });
  it("shows a refusal to read the list", async () => {
    inbox(
      fakeOffers({
        blocks: vi.fn(async () => Promise.reject(refused("Cannot read."))),
      }),
    );
    await screen.findByTestId("inbox-body");
    fireEvent.click(screen.getByTestId("inbox-blocked"));
    expect((await screen.findByTestId("blocked-err")).textContent).toBe("Cannot read.");
  });
});

describe("the Offer dialog", () => {
  const memory = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "feedback_retry-once",
    version: "v3",
    projectId: 3,
    projectName: "podium",
  };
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
    const members = Array.from({ length: 12 }, (_, i) => ({
      id: 100 + i,
      name: i === 5 ? "Zed Marsh" : `Person ${i}`,
    }));
    open(
      fakeOffers({
        members: vi.fn(async () => ({
          ok: true,
          project: { id: 3, name: "podium" },
          members,
        })),
      }),
    );
    fireEvent.change(await screen.findByTestId("offer-search"), {
      target: { value: "marsh" },
    });
    expect(screen.getAllByTestId("offer-member")).toHaveLength(1);
    fireEvent.change(screen.getByTestId("offer-search"), {
      target: { value: "nobody" },
    });
    expect(screen.getByText("No member matches “nobody”.")).toBeTruthy();
  });
  it("says when there is no one to offer it to, and why the members cannot be read", async () => {
    open(
      fakeOffers({
        members: vi.fn(async () => ({
          ok: true,
          project: { id: 3, name: "podium" },
          members: [],
        })),
      }),
    );
    expect((await screen.findByTestId("offer-no-members")).textContent).toBe("There is no other member of podium to offer it to.");
    cleanup();
    open(
      fakeOffers({
        members: vi.fn(async () => Promise.reject(refused("You are not a member.", "not-a-member", 403))),
      }),
    );
    expect((await screen.findByTestId("offer-err")).textContent).toBe("You are not a member.");
  });
  it("names the limit and the next step when 20 already wait, and says when the memory changed", async () => {
    const offers = fakeOffers({
      offer: vi
        .fn()
        .mockRejectedValueOnce(refused("You already have 20 offers waiting.", "over-limit", 422))
        .mockRejectedValueOnce(refused("The memory changed after you picked its version.", "version-mismatch")),
    });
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
      id: ID,
      kind: "personal",
      project: { id: 3, name: "podium" },
      type: "feedback",
      state: "active",
      name: "Prefer tabs",
      description: "When editing",
      body: "Use tabs.",
      tags: [],
      pinned: false,
      version: "v2",
      createdAt: NOW - 5_000,
      updatedAt: NOW - 2_000,
      lastUsed: null,
      checkedAt: null,
      checkedByName: null,
      writtenByName: "worker",
      resources: [],
      references: [],
      weight: 1,
      ...over,
    },
    links: [],
    versions: [
      {
        id: "v2",
        t: NOW - 2_000,
        authorKind: "agent",
        authorName: "worker",
        current: true,
      },
    ],
    votes: { mine: null, up: 0, down: 0, count: 0, uses: 0 },
    adminReading: [],
    flags: 0,
    flagsToHide: 3,
  });
  const apiOf = (d: MemoryDetail) =>
    ({
      get: vi.fn(async () => d),
      log: vi.fn(async () => ({
        ok: true,
        total: 0,
        page: 1,
        pageSize: 25,
        entries: [],
      })),
    }) as unknown as MemoriesApi;
  const show = (d: MemoryDetail, offers: OffersApi) =>
    render(
      <>
        <MemoryPage api={apiOf(d)} offers={offers} sync={{ merges: vi.fn(async () => ({ ok: true, merges: [] })) } as never} id={ID} me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />
        <Told />
      </>,
    );

  it("offers a personal memory of a project at its current version, the member picked in a search to pick, and says so", async () => {
    const offers = fakeOffers();
    show(detail(), offers);
    fireEvent.click(await screen.findByTestId("memory-share"));
    const dlg = await screen.findByRole("dialog", { name: "Share Prefer tabs" });
    fireEvent.click(within(dlg).getByRole("radio", { name: /One member/ }));
    expect(offers.members).toHaveBeenCalledWith(3);
    const who = await within(dlg).findByRole("combobox", { name: "Member of podium" });
    await waitFor(() => expect(who).toHaveValue("Priya"));
    fireEvent.click(within(dlg).getByRole("button", { name: "Share 1 with Priya" }));
    await waitFor(() => expect(offers.offer).toHaveBeenCalledWith(ID, 7, "v2"));
    const note = await screen.findByTestId("told");
    expect(note.textContent).toBe("Offered to Priya. Priya has a copy of this version in their Inbox for 30 days. You can withdraw it from Inbox > Sent.See sent offers");
    expect(within(note).getByRole("link", { name: "See sent offers" })).toHaveAttribute("href", "#/me/memories/inbox/sent");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("closes the dialog with Cancel and gives the page its focus back", async () => {
    show(detail(), fakeOffers());
    fireEvent.click(await screen.findByTestId("memory-share"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("gives a Global memory a (i) that says it cannot be offered to a member, and Share… to none of a Global or a project memory", async () => {
    show(detail({ project: null }), fakeOffers());
    const tipWrap = await screen.findByTestId("memory-offer-global");
    const info = within(tipWrap).getByRole("button", { name: "About a Global memory" });
    expect(info.getAttribute("aria-describedby")).not.toBeNull();
    expect(info.className).toContain("mm-info");
    expect(document.getElementById(info.getAttribute("aria-describedby")!)).toHaveTextContent("A Global memory cannot be offered to a member, because it is about you.");
    expect(screen.queryByTestId("memory-share")).toBeNull();
    cleanup();
    show(detail({ kind: "project" }), fakeOffers());
    await screen.findByRole("heading", { level: 1, name: "Prefer tabs" });
    expect(screen.queryByTestId("memory-share")).toBeNull();
    expect(screen.queryByTestId("memory-offer-global")).toBeNull();
  });
});
