// My memories (#1402, mockup/podium-my-memories.html): the address of each view, the overview, a project's list with its filters, search and pager, a memory's page (its text as text, the red notice of an Admin's read, an edit
// from the version seen, a stale one, vote, check, pin, move, delete and restore), Recently deleted, the person's own log, and the Project log a maintainer who is not an Admin reads. Nothing asks on a timer.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { clearMarks, holdMarks, marksOf } from "./searchMarks";
import { hashOf, viewOf, daysLeft } from "./memoriesView";
import { resetNoticeBoard, useNotices, useStatusLine } from "./components/noticeStore";
import { NoticeCorner } from "./components/NoticeCorner";
import { RespondError, type MemoriesApi, type MemoryDetail, type MemoryListRow, type MemoryOverview, type ProjectRecordLine } from "./respondApi";
import type { RespondMe } from "./types";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };
const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "podium", maintainer: true, personal: 2, shared: 1 }, { id: 5, name: "shop", maintainer: false, personal: 0, shared: 0 }], global: 1, trash: 1 };
const row = (over: Partial<MemoryListRow> = {}): MemoryListRow => ({
  id: "11111111-1111-1111-1111-111111111111", kind: "personal", projectId: 3, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", tags: ["style"], pinned: false, updatedAt: NOW - 2 * DAY, lastUsed: null, checkedAt: null, weight: 2.5, writtenByName: "worker", ...over,
});
const detail = (over: Partial<MemoryDetail["memory"]> = {}, rest: Partial<MemoryDetail> = {}): MemoryDetail => ({
  ok: true,
  memory: {
    id: "11111111-1111-1111-1111-111111111111", kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.\n\n<b>never markup</b>", tags: ["style"], pinned: false,
    version: "v1", createdAt: NOW - 5 * DAY, updatedAt: NOW - 2 * DAY, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [{ id: "r1", name: "notes", description: "more", content: "resource text" }], references: [{ kind: "path", value: "server/src/x.ts" }], weight: 2.5, ...over,
  },
  links: [{ id: "e1", kind: "related", direction: "to", memoryId: "22222222-2222-2222-2222-222222222222", name: "Other", description: "About other" }],
  versions: [{ id: "v1", t: NOW - 5 * DAY, authorKind: "agent", authorName: "worker", current: true }],
  votes: { mine: null, up: 0, down: 0, count: 0, uses: 1 },
  adminReading: [],
  flags: 0,
  flagsToHide: 3,
  ...rest,
});

function fakeApi(over: Partial<Record<keyof MemoriesApi, unknown>> = {}): MemoriesApi {
  const ok = (v: unknown) => vi.fn(async () => v);
  return {
    overview: ok(OVERVIEW),
    list: vi.fn(async () => ({ ok: true, total: 2, page: 1, pageSize: 50, sort: "changed", rows: [row({ pinned: true }), row({ id: "33333333-3333-3333-3333-333333333333", kind: "project", name: "Shared deploy", state: "flagged", lastUsed: NOW - DAY })] })),
    listAll: vi.fn(async () => ({ ok: true, total: 2, truncated: false, rows: [row({ pinned: true, mine: true, version: "v1" }), row({ id: "33333333-3333-3333-3333-333333333333", kind: "project", name: "Shared deploy", state: "flagged", lastUsed: NOW - DAY, mine: false })] })),
    copy: ok({ ok: true, id: "x", projectId: 3 }),
    flag: ok({ ok: true, state: "flagged" }),
    renameProject: ok({ ok: true, id: 3, name: "podium-shop" }),
    search: vi.fn(async () => ({ ok: true, more: false, cursor: null, rows: [row({ name: "Found one" }), row({ id: "44444444-4444-4444-4444-444444444444", projectId: 5, name: "Other project" })] })),
    trash: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 50, sort: "trashed", rows: [row({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", endsAt: NOW + 29 * DAY })] })),
    get: ok(detail()),
    version: ok({ ok: true, version: { id: "v1", t: NOW, authorName: "worker", name: "Prefer tabs", description: "", body: "old text", tags: [] } }),
    edit: ok({ ok: true, id: "x", version: "v2", changed: true }),
    remove: ok({ ok: true, id: "x", trashedAt: NOW, endsAt: NOW + 30 * DAY }),
    restore: ok({ ok: true, id: "x", state: "active" }),
    checked: ok({ ok: true, checkedAt: NOW }),
    pin: ok({ ok: true, pinned: true }),
    move: ok({ ok: true, projectId: 5 }),
    vote: ok({ ok: true }),
    withdrawVote: ok({ ok: true }),
    clearFlags: ok({ ok: true, state: "active" }),
    clearMyFlag: ok({ ok: true, state: "active" }),
    addLink: ok({ ok: true }),
    removeLink: ok({ ok: true }),
    log: vi.fn(async () => ({ ok: true, total: 2, page: 1, pageSize: 25, entries: [{ id: 2, t: NOW, act: "change", memoryId: "11111111-1111-1111-1111-111111111111", personId: 4, agentName: null }, { id: 1, t: NOW - DAY, act: "create", memoryId: null, personId: null, agentName: "worker" }] })),
    projects: ok({ projects: [] }),
    ...over,
  } as unknown as MemoriesApi;
}

const access = () => ({ record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "podium", total: 0, page: 1, pageSize: 25, rows: [] as ProjectRecordLine[], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) });

/** The person's machines for the Overview: the brain is on for one of them, unless a test says otherwise. */
const machines = (on: boolean) => ({ access: vi.fn(async () => ({ on: true, reporters: [{ key: "k1", on }], projects: [], agents: [], others: [] })) }) as never;

function show(hash: string, api: MemoriesApi = fakeApi(), me: RespondMe | null = ME, extra: { rev?: number; accessApi?: ReturnType<typeof access>; brainOn?: boolean; overview?: MemoryOverview; machinesOn?: boolean } = {}) {
  window.location.hash = hash;
  if (extra.overview) (api as unknown as { overview: unknown }).overview = vi.fn(async () => extra.overview);
  const accessApi = extra.accessApi ?? access();
  const ui = (rev: number) => <MyMemoriesPage me={me} brainOn={extra.brainOn ?? true} api={api} brainAccess={machines(extra.machinesOn ?? true)} access={accessApi} rev={rev} accessRev={0} now={NOW} />;
  const r = render(ui(extra.rev ?? 0));
  return { api, accessApi, rerender: (rev: number) => r.rerender(ui(rev)) };
}

/** The lower-right notices, drawn where a test can read them. */
function Notices() {
  const status = useStatusLine();
  return (
    <div data-testid="notices">
      {status && <p role="status">{status}</p>}
      {useNotices().map((n) => (
        <div key={n.key}>
          {n.body}
          {n.actions}
        </div>
      ))}
    </div>
  );
}

beforeEach(() => {
  window.location.hash = "";
  resetNoticeBoard();
});
afterEach(() => {
  clearMarks();
  cleanup();
  resetNoticeBoard();
});

describe("the address of each view", () => {
  it("round-trips every view and reads anything else as the overview", () => {
    const views = [{ view: "overview" }, { view: "global" }, { view: "trash" }, { view: "log" }, { view: "project", id: 3 }, { view: "projectLog", id: 3 }, { view: "memory", id: "11111111-1111-1111-1111-111111111111" }] as const;
    for (const v of views) expect(viewOf(hashOf(v))).toEqual(v);
    expect(viewOf("#/me/memories/project/x")).toEqual({ view: "overview" });
    expect(viewOf("#/me/memories/memory/%3Cscript%3E")).toEqual({ view: "overview" });
    expect(viewOf("#/board")).toEqual({ view: "overview" });
  });
  it("says how long is left", () => {
    expect(daysLeft(NOW + DAY, NOW)).toBe("1 day");
    expect(daysLeft(NOW + 29 * DAY - 1, NOW)).toBe("29 days");
  });
});

describe("headings", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  it("has exactly one h1 on every view and state", async () => {
    const views: [string, RespondMe | null, MemoriesApi?][] = [
      ["#/me/memories", ME],
      ["#/me/memories/project/3", ME],
      ["#/me/memories/project/99", ME],
      ["#/me/memories/global", ME],
      ["#/me/memories/trash", ME],
      ["#/me/memories/log", ME],
      ["#/me/memories/project/3/log", ME],
      [`#/me/memories/memory/${id}`, ME],
      [`#/me/memories/memory/${id}`, ME, fakeApi({ get: vi.fn(async () => Promise.reject(new RespondError(404, { error: "x", code: "not-found" }))) })],
      ["#/me/memories", { ...ME, signedIn: false, name: null, id: null }],
      ["#/me/memories", null],
    ];
    for (const [hash, me, api] of views) {
      show(hash, api ?? fakeApi(), me);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
      expect(screen.getAllByRole("heading", { level: 1 }), hash).toHaveLength(1);
      cleanup();
    }
  });
  it("gives the embedded Project log a back link with the app's back icon", async () => {
    show("#/me/memories/project/3/log");
    const back = await screen.findByRole("link", { name: "podium" });
    expect(back.querySelector("svg")).not.toBeNull();
    expect(back).toHaveAttribute("href", "#/me/memories/project/3");
  });
});

describe("who sees the page", () => {
  it("asks a person who is not signed in to sign in, and says the admin secret has no memories", () => {
    show("#/me/memories", fakeApi(), { ...ME, signedIn: false, name: null, id: null });
    expect(screen.getByText("Sign in to see your memories")).toBeInTheDocument();
    cleanup();
    show("#/me/memories", fakeApi(), { ...ME, name: "Admin", id: null, admin: true });
    expect(screen.getByText("The admin secret has no memories")).toBeInTheDocument();
  });
  it("says the brain is off, and asks nothing, when the Admin's flag is off", () => {
    const { api } = show("#/me/memories", fakeApi(), ME, { brainOn: false });
    expect(screen.getByText("The brain is off")).toBeInTheDocument();
    expect(api.overview).not.toHaveBeenCalled();
  });
  it("says what could not be loaded", async () => {
    show("#/me/memories", fakeApi({ overview: vi.fn(async () => Promise.reject(new RespondError(500, { error: "boom" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your memories: boom");
  });
});

/** What the server's dashboard sends (#1673): a visit on day 20, two changes, thirty days of use, and one project with something to look at. */
const VISIT = NOW - 3 * DAY;
const DASH: MemoryOverview = {
  ...OVERVIEW,
  lastVisit: VISIT,
  needs: { requests: 2, offers: 0, conflicts: 0, imports: 0, paused: 0, review: 0, total: 2 },
  since: {
    changed: 2,
    uses: 9,
    votes: { up: 4, down: 1 },
    rows: [
      { id: "11111111-1111-1111-1111-111111111111", name: "Prefer tabs", kind: "personal", projectId: 3, version: "v2", changedAt: NOW - DAY, by: "worker", byKind: "agent", byYou: false },
      { id: "33333333-3333-3333-3333-333333333333", name: "Shared deploy", kind: "project", projectId: null, version: "v1", changedAt: NOW - 2 * DAY, by: "Ed", byKind: "person", byYou: true },
    ],
  },
  usage: Array.from({ length: 30 }, (_, i) => ({ day: NOW - (29 - i) * DAY, use: i % 7, notRelevant: 0 })),
  health: {
    projects: [
      { id: 3, name: "podium", memories: 3, stale: 2, down: 1, never: 0, flagged: 1 },
      { id: 5, name: "shop", memories: 0, stale: 0, down: 0, never: 0, flagged: 0 },
    ],
    global: { id: null, name: "Global", memories: 1, stale: 1, down: 0, never: 1, flagged: 0 },
    total: { memories: 4, stale: 3, down: 1, never: 1, flagged: 1 },
    truncated: false,
  },
};

describe("the overview", () => {
  it("lists each project, Global and the nav with its icons, Recently deleted and My log", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    expect(await screen.findAllByTestId("health-card")).toHaveLength(3);
    const nav = screen.getByRole("navigation", { name: "My memories" });
    expect(within(nav).getByRole("link", { name: /podium/ })).toHaveAttribute("href", "#/me/memories/project/3");
    expect(within(nav).getByRole("link", { name: /Recently deleted/ })).toHaveTextContent("1");
    expect(within(nav).getByRole("link", { name: /Overview/ })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: /My log/ })).toBeInTheDocument();
    expect(nav.querySelectorAll("svg.gi")).toHaveLength(5);
    expect(within(nav).getByRole("link", { name: "Memories" })).toHaveAttribute("href", "#/me/memories/settings/memories");
    expect(within(nav).getByRole("link", { name: "Tags" })).toHaveAttribute("href", "#/me/memories/settings/tags");
  });
  it("opens Requests across projects for a maintainer, and a member's own project for one who maintains none", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    expect(within(nav).getByRole("link", { name: /Requests/ })).toHaveAttribute("href", "#/me/memories/requests");
    cleanup();
    const member = { ...DASH, projects: DASH.projects.map((p) => ({ ...p, maintainer: false })) };
    show("#/me/memories", fakeApi(), ME, { overview: member });
    const theirs = await screen.findByRole("navigation", { name: "My memories" });
    await waitFor(() => expect(within(theirs).getByRole("link", { name: /Requests/ })).toHaveAttribute("href", "#/me/memories/project/3/requests"));
  });
  it("shows what waits in the need colour with a hidden word, and never a 0", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    const overview = within(nav).getByRole("link", { name: /Overview/ });
    expect(overview).toHaveTextContent("2 waiting");
    expect(overview.querySelector(".n")).toHaveClass("mm-needn");
    expect(within(nav).getByRole("link", { name: /Requests/ })).toHaveTextContent("2 waiting");
    expect(within(nav).getByRole("link", { name: "Inbox" })).toHaveTextContent(/^Inbox$/);
    expect(within(nav).getByRole("link", { name: "Review" })).toHaveTextContent(/^Review$/);
    expect(within(nav).getByRole("link", { name: "Paused syncs" })).not.toHaveTextContent("0");
  });
  it("opens the six tiles on their pages, with None when nothing waits", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    const tiles = within(await screen.findByTestId("overview-needs"));
    expect(tiles.getAllByRole("link")).toHaveLength(6);
    expect(tiles.getByTestId("need-requests")).toHaveAttribute("href", "#/me/memories/requests");
    expect(tiles.getByTestId("need-requests")).toHaveTextContent("Changes to approve2Members and agents ask to change project memories.");
    expect(tiles.getByTestId("need-requests")).toHaveClass("mm-need");
    expect(tiles.getByTestId("need-offers")).toHaveAttribute("href", "#/me/memories/inbox");
    expect(tiles.getByTestId("need-offers")).toHaveTextContent("Offers in your InboxNoneNothing waiting.");
    expect(tiles.getByTestId("need-offers")).not.toHaveClass("mm-need");
    for (const [k, to] of [["conflicts", "conflicts"], ["imports", "import"], ["paused", "paused"], ["review", "review"]] as const) expect(tiles.getByTestId(`need-${k}`)).toHaveAttribute("href", `#/me/memories/${to}`);
    expect(screen.getByText("Each waits for your decision. Nothing changes until you make it.")).toBeInTheDocument();
  });
  it("says nothing waits, and sends a person in no project to the empty Requests page", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: { ...DASH, projects: [], needs: { ...DASH.needs!, requests: 0, total: 0 } } });
    expect(await screen.findByText("Nothing waits on you right now.")).toBeInTheDocument();
    expect(screen.getByTestId("need-requests")).toHaveAttribute("href", "#/me/memories/requests");
  });
  it("leads with the last visit and shows what changed since", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    expect(await screen.findByText(/what changed since you last looked on .* UTC\./)).toBeInTheDocument();
    const since = within(screen.getByTestId("overview-since"));
    expect(since.getByText("Memories your agents changed").parentElement).toHaveTextContent("2");
    expect(since.getByText("Times your memories were used").parentElement).toHaveTextContent("9");
    expect(since.getByText("Votes on your memories").parentElement).toHaveTextContent("+4, −1");
    const rows = within(screen.getByTestId("what-changed"));
    expect(rows.getByRole("link", { name: "Prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    expect(rows.getByText(/podium\. Changed by your agent worker/)).toBeInTheDocument();
    expect(rows.getByText(/Global\. Changed by you/)).toBeInTheDocument();
    expect(rows.getByTestId("list-them-all")).toHaveAttribute("href", "#/me/memories/project/3?quick=since");
  });
  it("says nothing changed, and leads without a visit on the first one", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: { ...DASH, lastVisit: null, since: { ...DASH.since!, changed: 0, rows: [] } } });
    expect(await screen.findByText("Nothing changed since your last visit.")).toBeInTheDocument();
    expect(screen.getByText("What your agents remember across all your projects, and what waits on you.")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Since your last visit" })).toBeInTheDocument();
    expect(screen.queryByText("Your last visit")).toBeNull();
    expect(screen.getByTestId("list-them-all")).toHaveAttribute("href", "#/me/memories/project/3?quick=since");
  });
  it("draws 30 bars in two tones with a marker, a legend and the numbers, and opens the list sorted by last use", async () => {
    render(<Notices />);
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    const chart = await screen.findByTestId("usage-chart");
    const bars = [...chart.querySelectorAll<HTMLElement>(".mm-col")];
    expect(bars).toHaveLength(30);
    expect(bars.filter((b) => b.classList.contains("mm-col-new"))).toHaveLength(3);
    // The bars are a pointer shortcut: hidden from assistive technology and not focusable.
    for (const b of bars) {
      expect(b).toHaveAttribute("aria-hidden", "true");
      expect(b.tagName).toBe("SPAN");
      expect(b.hasAttribute("tabindex")).toBe(false);
    }
    expect(bars[29]!.title).toMatch(/uses?\. .*\. Since your last visit$/);
    expect(bars[0]!.title).not.toMatch(/Since your last visit/);
    // Each row of the numbers has the real button.
    const rowButtons = screen.getAllByTestId("chart-day");
    expect(rowButtons).toHaveLength(30);
    expect(rowButtons[0]).toHaveAccessibleName(/^[A-Z][a-z]{2} \d+, \d+ uses?: list memories by last use$/);
    expect(screen.getByText("Your last visit")).toBeInTheDocument();
    expect(screen.getByText(/Since your last visit/, { selector: ".mm-key2" })).toHaveTextContent("Before it");
    const table = within(screen.getByTestId("usage-chart")).getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(31);
    fireEvent.click(bars[3]!);
    expect(window.location.hash).toBe("#/me/memories/project/3?sort=used");
    expect(await screen.findByText("Sorted by last used")).toBeInTheDocument();
    act(() => {
      window.location.hash = "#/me/memories";
    });
    fireEvent.click((await screen.findAllByTestId("chart-day"))[5]!);
    expect(window.location.hash).toBe("#/me/memories/project/3?sort=used");
  });
  it("draws one tone and no marker on a first visit, and none of the chart's numbers without data", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: { ...DASH, lastVisit: null, usage: [] } });
    expect(await screen.findByTestId("usage-chart")).toBeInTheDocument();
    expect(screen.queryAllByTestId("chart-day")).toHaveLength(0);
    expect(document.querySelectorAll(".mm-col")).toHaveLength(0);
    expect(screen.queryByText("Your last visit")).toBeNull();
  });
  it("shows the health totals and one card per project and Global, each number opening that list filtered", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    const row = within(await screen.findByTestId("overview-health"));
    expect(row.getByText("Not checked in 90 days").parentElement).toHaveTextContent("3Of 4 memories.");
    expect(row.getByText("Flagged").parentElement).toHaveTextContent("1");
    const cards = screen.getAllByTestId("health-card");
    const podium = within(cards[0]!);
    expect(podium.getByRole("link", { name: "2 in podium: not checked in 90 days" })).toHaveAttribute("href", "#/me/memories/project/3?quick=stale");
    expect(podium.getByRole("link", { name: "1 in podium: voted down" })).toHaveAttribute("href", "#/me/memories/project/3?quick=down");
    expect(podium.getByRole("link", { name: "1 in podium: flagged" })).toHaveAttribute("href", "#/me/memories/project/3?state=flagged");
    expect(podium.queryByText("Nothing here needs a look.")).toBeNull();
    expect(within(cards[1]!).getByText("Nothing here needs a look.")).toBeInTheDocument();
    const global = within(cards[2]!);
    expect(global.getByRole("link", { name: "1 in Global: never used" })).toHaveAttribute("href", "#/me/memories/global?quick=never");
    expect(global.getByRole("link", { name: "Global" })).toHaveAttribute("href", "#/me/memories/global");
  });
  it("says when the figures are of the newest memories only", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: { ...DASH, health: { ...DASH.health!, truncated: true } } });
    expect(await screen.findByText(/newest 1000 memories/)).toBeInTheDocument();
  });
  it("opens What changed in Changes mode against the current version, and switches to Text", async () => {
    const api = fakeApi({
      get: vi.fn(async () => detail({}, { versions: [{ id: "v2", t: NOW - DAY, authorKind: "agent", authorName: "worker", current: true }, { id: "v1", t: NOW - 5 * DAY, authorKind: "person", authorName: "Ed", current: false }] })),
      version: vi.fn(async (_id: string, vid: string) => ({ ok: true, version: { id: vid, t: NOW, authorName: "x", name: "Prefer tabs", description: "", body: vid === "v1" ? "Use tabs.\nold line" : "Use tabs.\nnew line", tags: [] } })),
    });
    show("#/me/memories", api, ME, { overview: DASH });
    fireEvent.click(await screen.findByRole("button", { name: "What changed in Prefer tabs" }));
    const dialog = await screen.findByTestId("overview-version");
    const diff = await within(dialog).findByTestId("request-diff");
    // Only the current and the previous version were read.
    expect((api.version as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1]).sort()).toEqual(["v1", "v2"]);
    expect(diff).toHaveTextContent("old line");
    expect(diff).toHaveTextContent("new line");
    expect(within(dialog).getByRole("button", { name: "Changes" })).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByLabelText("Compared with")).toHaveValue("v2");
    fireEvent.click(within(dialog).getByRole("button", { name: "Text" }));
    expect(within(dialog).getByTestId("version-text")).toHaveTextContent("old line");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("overview-version")).toBeNull());
  });
  it("reads another version only when it is picked in Compared with", async () => {
    const api = fakeApi({
      get: vi.fn(async () => detail({}, { versions: [{ id: "v3", t: NOW, authorKind: "agent", authorName: "worker", current: true }, { id: "v2", t: NOW - DAY, authorKind: "agent", authorName: "worker", current: false }, { id: "v1", t: NOW - 5 * DAY, authorKind: "person", authorName: "Ed", current: false }] })),
      version: vi.fn(async (_id: string, vid: string) => ({ ok: true, version: { id: vid, t: NOW, authorName: "x", name: "Prefer tabs", description: "", body: `body ${vid}`, tags: [] } })),
    });
    show("#/me/memories", api, ME, { overview: DASH });
    fireEvent.click(await screen.findByRole("button", { name: "What changed in Prefer tabs" }));
    const dialog = await screen.findByTestId("overview-version");
    await within(dialog).findByTestId("request-diff");
    const calls = () => (api.version as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[1]).sort();
    expect(calls()).toEqual(["v2", "v3"]);
    fireEvent.change(within(dialog).getByLabelText("Compared with"), { target: { value: "v1" } });
    await waitFor(() => expect(calls()).toEqual(["v1", "v2", "v3"]));
    expect(await within(dialog).findByTestId("request-diff")).toHaveTextContent("body v1");
    fireEvent.change(within(dialog).getByLabelText("Compared with"), { target: { value: "v3" } });
    expect(calls()).toEqual(["v1", "v2", "v3"]);
  });
  it("opens a memory with one version as Text, and says when it cannot be read", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH });
    fireEvent.click(await screen.findByRole("button", { name: "What changed in Prefer tabs" }));
    const dialog = await screen.findByTestId("overview-version");
    expect(await within(dialog).findByTestId("version-text")).toHaveTextContent("old text");
    expect(within(dialog).getByRole("button", { name: "Changes" })).toBeDisabled();
    expect(within(dialog).getByText(/This is what agents get now/)).toBeInTheDocument();
  });
  it("says why the history could not be read", async () => {
    show("#/me/memories", fakeApi({ get: vi.fn(async () => Promise.reject(new RespondError(404, { error: "gone" }))) }), ME, { overview: DASH });
    fireEvent.click(await screen.findByRole("button", { name: "What changed in Prefer tabs" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("gone");
  });
  it("is an introduction while the brain is off on every machine and nothing waits or is held, and opens Settings > Memories", async () => {
    const bare: MemoryOverview = { ...DASH, projects: [], global: 0, trash: 0, needs: { requests: 0, offers: 0, conflicts: 0, imports: 0, paused: 0, review: 0, total: 0 } };
    show("#/me/memories", fakeApi(), ME, { overview: bare, machinesOn: false });
    expect(await screen.findByText("The brain is off on all your machines")).toBeInTheDocument();
    expect(screen.getByText("What your agents remember, across all your projects, once the brain is on.")).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").filter((li) => li.closest(".mm-intro"))).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Open Memories" })).toHaveAttribute("href", "#/me/memories/settings/memories");
    expect(screen.queryByTestId("overview-needs")).toBeNull();
  });
  it("never hides what waits behind the introduction: with the brain off, work waiting or memories held show the dashboard", async () => {
    show("#/me/memories", fakeApi(), ME, { overview: DASH, machinesOn: false });
    expect(await screen.findByTestId("need-requests")).toHaveTextContent("2");
    expect(screen.queryByTestId("overview-off")).toBeNull();
  });
  it("asks for the dashboard only on the Overview, and the plain overview everywhere else", async () => {
    const api = fakeApi();
    show("#/me/memories", api, ME, { overview: DASH });
    await screen.findByTestId("overview-needs");
    const calls = (api.overview as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls.some((c) => c[0] === true)).toBe(true);
    expect(calls.some((c) => c.length === 0)).toBe(true);
    cleanup();
    const other = fakeApi();
    show("#/me/memories/project/3", other, ME, { overview: DASH });
    await screen.findByRole("button", { name: /Never used/ });
    expect((other.overview as ReturnType<typeof vi.fn>).mock.calls.every((c) => c.length === 0)).toBe(true);
  });
  it("says so when the dashboard cannot be read, and keeps what waits on the person", async () => {
    const overview = vi.fn(async (dashboard?: boolean) => (dashboard ? Promise.reject(new RespondError(500, { error: "slow" })) : DASH));
    show("#/me/memories", fakeApi({ overview }));
    expect(await screen.findByText(/Could not load the rest of the page: slow/)).toBeInTheDocument();
    expect(screen.getByTestId("need-requests")).toHaveTextContent("2");
  });
  it("shows the dashboard, with nothing waiting, when the machines cannot be read or the server is older", async () => {
    show("#/me/memories", fakeApi());
    expect(await screen.findByTestId("overview-needs")).toBeInTheDocument();
    expect(screen.getByText("Nothing waits on you right now.")).toBeInTheDocument();
    expect(screen.queryByTestId("overview-off")).toBeNull();
  });
  it("opens Settings > Tags, with the count of tags on its menu item", async () => {
    const api = fakeApi();
    api.tags = vi.fn(async () => ({ ok: true as const, tags: [{ tag: "lint", yours: 1, others: 0, projects: [{ id: null, name: "Global" }] }] }));
    show("#/me/memories/settings/tags", api, ME, { overview: { ...DASH, tags: 1 } });
    expect(await screen.findByRole("heading", { name: "Tags", level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Rename lint" })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "My memories" })).getByRole("link", { name: /^Tags/ })).toHaveTextContent("Tags1");
    // The chip opens the list with the tag in its search box, and the focus there.
    fireEvent.click(screen.getByRole("button", { name: "Show memories tagged lint" }));
    const search = await screen.findByRole("searchbox", { name: "Search" });
    expect(search).toHaveValue("#lint");
    await waitFor(() => expect(search).toHaveFocus());
  });

  it("keeps the server's counts in the menu while the Admin has the brain off (#1689)", async () => {
    show("#/me/memories/settings/memories", fakeApi(), ME, { brainOn: false, overview: { ...DASH, needs: { requests: 2, offers: 3, conflicts: 1, imports: 0, paused: 0, review: 4, total: 10 } } });
    const nav = within(await screen.findByRole("navigation", { name: "My memories" }));
    expect(nav.getByRole("link", { name: /^Overview/ })).toHaveTextContent("10");
    expect(nav.getByRole("link", { name: /^Inbox/ })).toHaveTextContent("3");
    expect(nav.getByRole("link", { name: /^Review(?!er)/ })).toHaveTextContent("4");
  });

  it("opens a list with the quick filter pressed, the State on Flagged, or sorted by last use", async () => {
    show("#/me/memories/project/3?quick=since", fakeApi(), ME, { overview: DASH });
    expect(await screen.findByRole("button", { name: /Changed since your last visit/ })).toHaveAttribute("aria-pressed", "true");
    cleanup();
    show("#/me/memories/project/3?state=flagged", fakeApi(), ME, { overview: DASH });
    expect(await screen.findByLabelText("State")).toHaveValue("Flagged");
    cleanup();
    show("#/me/memories/global?sort=used", fakeApi(), ME, { overview: DASH });
    expect(await screen.findByLabelText("Sort by")).toHaveValue("used");
  });
  it("shows an empty person the dashboard with zeros and no project cards", async () => {
    show("#/me/memories", fakeApi({ overview: vi.fn(async () => ({ ok: true, projects: [], global: 0, trash: 0 })) }));
    expect(await screen.findByTestId("overview-needs")).toBeInTheDocument();
    expect(screen.queryAllByTestId("health-card")).toHaveLength(0);
  });
});

/** The lower-right notices a change raises, drawn where a test can read them. */
function NoticeProbe() {
  const notices = useNotices();
  return (
    <div data-testid="notices">
      {notices.map((n) => (
        <div key={n.key}>
          {n.body}
          {n.actions}
        </div>
      ))}
    </div>
  );
}
const ID1 = "11111111-1111-1111-1111-111111111111";
const ID2 = "33333333-3333-3333-3333-333333333333";
const ID3 = "66666666-6666-6666-6666-666666666666";
/** The rows a project's list is given: yours (pinned, checked), a project memory of someone else's that is flagged, and a project memory of yours with a change waiting. */
const listRows = (): MemoryListRow[] => [
  row({ pinned: true, mine: true, version: "v1", weight: 4.2, checkedAt: NOW - DAY, lastUsed: NOW - 3 * DAY, tags: ["style", "api"] }),
  row({ id: ID2, kind: "project", name: "Shared deploy", state: "flagged", flaggers: 2, mine: false, version: "v9", weight: 1.5, lastUsed: null, updatedAt: NOW - 20 * DAY, votedDown: true, tags: [] }),
  row({ id: ID3, kind: "project", name: "Release notes", mine: true, changeWaiting: true, version: "v3", weight: 3, lastUsed: NOW - DAY, tags: ["docs"] }),
];
const withList = (rows: MemoryListRow[] = listRows(), over: Partial<Record<keyof MemoriesApi, unknown>> = {}) => fakeApi({ listAll: vi.fn(async () => ({ ok: true, total: rows.length, truncated: false, rows })), ...over });
const bigList = (n: number): MemoryListRow[] => Array.from({ length: n }, (_, i) => row({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, name: `Memory ${String(i).padStart(3, "0")}`, weight: n - i, mine: true, version: "v1", tags: [] }));
const table = async () => within(await screen.findByTestId("memory-list"));
const names = async () => (await table()).getAllByRole("link").map((a) => a.textContent);
const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
const menuOf = async (name: string) => {
  const tr = await rowOf(name);
  fireEvent.click(within(tr).getByText("Actions"));
  return within(tr);
};

describe("a project's list", () => {
  it("reads the whole list once, shows a pin, who wrote another person's memory, a state in a word and Never and Nov 25 as the board words them, with no pager for a few rows", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    const t = await table();
    expect(api.listAll).toHaveBeenCalledWith({ project: 3 });
    expect(t.getByText("Pinned:")).toBeInTheDocument();
    expect(t.getAllByText(/^by /).map((e) => e.textContent)).toEqual(["by worker"]);
    expect(t.getByText("2 Flagged").closest(".badge")).toHaveStyle({ whiteSpace: "" });
    expect(t.getByText("Checked")).toBeInTheDocument();
    expect(t.getByText("Change waiting")).toBeInTheDocument();
    expect(t.getByRole("link", { name: "Prefer tabs" })).toHaveAttribute("href", `#/me/memories/memory/${ID1}`);
    expect(t.getByText("Never")).toBeInTheDocument();
    expect(t.getByText("3 days ago")).toBeInTheDocument();
    expect(t.getAllByText("Jan 13")).toHaveLength(2);
    expect(t.getByText("Dec 26")).toBeInTheDocument();
    // Active is plain: no dot, and the board's three scope words with their shapes.
    expect(t.getAllByText("Project memory")).toHaveLength(2);
    expect(t.getByText("Personal").closest(".badge")!.querySelector("svg")).not.toBeNull();
    expect(screen.queryByLabelText("Rows per page")).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Source" })).toBeNull();
    expect(screen.getByRole("button", { name: "Rename project" })).toBeInTheDocument();
  });
  it("sorts by Weight, heaviest first (pinned leads), and a header sorts its column and turns it round", async () => {
    show("#/me/memories/project/3", withList());
    expect(await names()).toEqual(["Prefer tabs", "Release notes", "Shared deploy"]);
    const head = screen.getByRole("columnheader", { name: /Weight/ });
    expect(head).toHaveAttribute("aria-sort", "descending");
    fireEvent.click(within(screen.getByRole("columnheader", { name: /^Memory/ })).getByRole("button"));
    expect(await names()).toEqual(["Prefer tabs", "Release notes", "Shared deploy"]);
    expect(screen.getByRole("columnheader", { name: /^Memory/ })).toHaveAttribute("aria-sort", "ascending");
    fireEvent.click(within(screen.getByRole("columnheader", { name: /^Memory/ })).getByRole("button"));
    expect(await names()).toEqual(["Shared deploy", "Release notes", "Prefer tabs"]);
    fireEvent.click(within(screen.getByRole("columnheader", { name: /Last used/ })).getByRole("button"));
    expect(await names()).toEqual(["Release notes", "Prefer tabs", "Shared deploy"]);
    // The narrow layout's own Sort by select does the same.
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "changed" } });
    expect(screen.getByRole("columnheader", { name: /Changed/ })).toHaveAttribute("aria-sort", "descending");
  });
  it("filters by State, Type, Scope and Written by, counts the quick filters, says what matched, and clears", async () => {
    show("#/me/memories/project/3", withList());
    await table();
    expect(screen.getByRole("button", { name: /Not checked in 90 days\s*2/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /Voted down\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Never used\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Changed since your last visit\s*0/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText(/Search looks in the title, description, text and tags/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("State"), { target: { value: "Flagged" } });
    expect(await names()).toEqual(["Shared deploy"]);
    expect(screen.getByText(/1 of 3 memories match\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filters" }));
    expect(await names()).toHaveLength(3);
    fireEvent.change(screen.getByLabelText("Written by"), { target: { value: "others" } });
    expect(await names()).toEqual(["Shared deploy"]);
    fireEvent.change(screen.getByLabelText("Written by"), { target: { value: "mine" } });
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "project" } });
    expect(await names()).toEqual(["Release notes"]);
    fireEvent.change(screen.getByLabelText("Scope"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Written by"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "user" } });
    expect(await screen.findByText("No memory matches")).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search and filters" })[1]!);
    fireEvent.click(screen.getByRole("button", { name: /Voted down/ }));
    expect(screen.getByRole("button", { name: /Voted down/ })).toHaveAttribute("aria-pressed", "true");
    expect(await names()).toEqual(["Shared deploy"]);
    expect(screen.getByText(/1 of 3 memories match, voted down\./)).toBeInTheDocument();
  });
  it("is Global without the Scope and Written by filters, Rename project and the Scope word Project memory", async () => {
    show("#/me/memories/global", withList([row({ projectId: null, mine: true, version: "v1" })]));
    const t = await table();
    expect(screen.queryByLabelText("Scope")).toBeNull();
    expect(screen.queryByLabelText("Written by")).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename project" })).toBeNull();
    expect(t.getByText("Global")).toBeInTheDocument();
    expect(screen.getByLabelText("State")).toBeInTheDocument();
  });
  it("shows the pager only above 25 rows, with rows per page 25, 50 and 100", async () => {
    show("#/me/memories/project/3", withList(bigList(26)));
    expect(await screen.findByText("Showing 1 to 26 of 26")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "25" } });
    expect(await screen.findByText("Showing 1 to 25 of 26")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Showing 26 to 26 of 26")).toBeInTheDocument();
    cleanup();
    show("#/me/memories/project/3", withList(bigList(25)));
    await table();
    expect(screen.queryByLabelText("Rows per page")).toBeNull();
  });
  it("searches through the POST route for this project, marks the words, shows the line of the text, mixes in #tags, and the words are in no address", async () => {
    const search = vi.fn(async () => ({ ok: true as const, more: false, cursor: null, rows: [{ ...row({ id: ID1 }), snippet: "…the idempotency key is sent…" }, row({ id: "44444444-4444-4444-4444-444444444444", projectId: 5, name: "Other project" })] }));
    const { api } = show("#/me/memories/project/3", withList(listRows(), { search }));
    await table();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "#api idempotency" } });
    await screen.findByText(/In the text:/);
    expect(api.search).toHaveBeenCalledWith({ query: "idempotency", limit: 50, project: 3, tags: ["api"] });
    expect(await names()).toEqual(["Prefer tabs"]);
    expect(document.querySelector(".mm-snip mark.mm-hit")).toHaveTextContent("idempotency");
    expect(screen.getByText(/1 of 3 memories match, tagged/)).toHaveTextContent("tagged api and with “idempotency”.");
    expect(window.location.hash).not.toContain("idempotency");
    // The tag that matched is the whole chip in the search tone.
    expect(screen.getAllByRole("button", { name: /Show memories tagged api, matches your search/ })[0]).toHaveClass("mm-on");
    cleanup();
    show("#/me/memories/project/3", withList());
    await table();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "#docs" } });
    expect(await names()).toEqual(["Release notes"]);
  });
  it("follows a search's cursor for more", async () => {
    const search = vi.fn(async (b: { cursor?: string }) => (b.cursor ? { ok: true as const, more: false, cursor: null, rows: [row({ id: ID3 })] } : { ok: true as const, more: true, cursor: "c1", rows: [row({ id: ID1 })] }));
    show("#/me/memories/project/3", withList(listRows(), { search }));
    await table();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "page" } });
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }, { timeout: 3000 }));
    await waitFor(async () => expect(await names()).toEqual(["Prefer tabs", "Release notes"]));
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });
  it("turns the search off while the brain is re-indexed, and says when it is back, or when the search is refused for it", async () => {
    show("#/me/memories/project/3", withList(), ME, { overview: { ...OVERVIEW, indexing: true } });
    await table();
    expect(screen.getByTestId("reindexing")).toHaveTextContent("The brain is being re-indexed.");
    expect(screen.getByLabelText("Search")).toBeDisabled();
    expect(screen.getByText("Search is back when the index is rebuilt.")).toBeInTheDocument();
    cleanup();
    const search = vi.fn(async () => Promise.reject(new RespondError(503, { error: "indexing", code: "indexing" })));
    show("#/me/memories/project/3", withList(listRows(), { search }));
    await table();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tabs" } });
    expect(await screen.findByText("Search is back when the index is rebuilt.")).toBeInTheDocument();
    expect(await names()).toHaveLength(3);
  });
  it("says there is nothing, and what a Global memory is", async () => {
    show("#/me/memories/global", withList([]));
    expect(await screen.findByText("No memories yet")).toBeInTheDocument();
    expect(screen.getByText(/A Global memory is a preference about you/)).toBeInTheDocument();
    cleanup();
    show("#/me/memories/project/3", withList([]));
    expect(await screen.findByText(/Your agents save memories here once the brain is on/)).toBeInTheDocument();
  });
  it("is refused with the server's own words", async () => {
    show("#/me/memories/project/3", withList([], { listAll: vi.fn(async () => Promise.reject(new RespondError(403, { error: "you are not a member of this project", code: "not-a-member" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not a member");
  });
  it("is not drawn for a project that is not the person's", async () => {
    show("#/me/memories/project/99");
    expect(await screen.findByText("Not one of your projects")).toBeInTheDocument();
  });
  it("picks a tag in a search to pick with the number of memories each has, and writes it into the search", async () => {
    show("#/me/memories/project/3", withList());
    await table();
    const box = screen.getByRole("combobox", { name: "Tag" });
    fireEvent.click(box);
    const list = screen.getByRole("listbox", { name: "tags" });
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(["All tagsNo tag filter", "api1 memory", "docs1 memory", "style1 memory"]);
    expect(list).toHaveTextContent("Showing 3 of 3");
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(list).toHaveTextContent("No tag matches “zzz”.");
    fireEvent.change(box, { target: { value: "do" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByLabelText("Search")).toHaveValue("#docs");
    expect(box).toHaveValue("docs");
    expect(await names()).toEqual(["Release notes"]);
    // Open on the one picked, so two Ups reach All tags.
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(screen.getByLabelText("Search")).toHaveValue("");
    fireEvent.click(box);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveAttribute("aria-expanded", "false");
  });
  it("marks an Admin's read on the project memories' rows", async () => {
    show("#/me/memories/project/3", withList([row({ id: ID2, kind: "project", mine: false, name: "Shared deploy", adminReading: true })]));
    expect((await table()).getByTestId("admin-reading")).toHaveTextContent("An Admin is reading it");
  });
});

describe("the strip of what needs the person in a project", () => {
  const sync = (over: Partial<Record<string, unknown>> = {}) => ({
    conflicts: vi.fn(async () => ({ ok: true, conflicts: [{ id: "c1", memoryId: ID1, name: "x", machine: "m", harness: "h", folderId: "f1", createdAt: NOW }] })),
    waiting: vi.fn(async () => ({ ok: true, uploads: [{ id: "u1", kind: "import", reporterKey: "k", folderId: "f1", harness: "h", applied: false }, { id: "u2", kind: "pause", reporterKey: "k", folderId: "f1", harness: "h", applied: false }, { id: "u3", kind: "pause", reporterKey: "k", folderId: "other", harness: "h", applied: false }] })),
    folders: vi.fn(async () => ({ ok: true, folders: [{ reporterKey: "k", folderId: "f1", projectId: 3 }, { reporterKey: "k", folderId: "other", projectId: 5 }], projects: [] })),
    merges: vi.fn(async () => ({ merges: [] })),
    ...over,
  });
  it("has one button for each kind that waits, with its count, and leads to the page that handles it", async () => {
    const offers = { inbox: vi.fn(async () => ({ ok: true, total: 2, page: 1, pageSize: 100, rows: [{ projectId: 3 }, { projectId: 3 }, { projectId: 5 }] })) };
    const review = { proposals: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 100, counts: { open: 1, decided: 0 }, rows: [{ projectId: 3 }] })) };
    const requests = { project: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, you: { member: true, maintainer: true, actsAsMaintainer: true, admin: false, canAsk: false, canSendRequests: true, canDecide: true }, maintainers: { count: 1, names: ["Ed"] }, noMaintainer: false, requests: { pending: 4 }, held: 0, ask: { state: "none" }, limits: { flagsToHide: 3 } })) };
    window.location.hash = "#/me/memories/project/3";
    render(<MyMemoriesPage me={ME} brainOn api={withList()} access={access()} sync={sync() as never} offers={offers as never} review={review as never} requests={requests as never} rev={0} accessRev={0} now={NOW} />);
    const strip = await screen.findByRole("region", { name: "Needs you in podium" });
    await waitFor(() => expect(within(strip).getAllByRole("link")).toHaveLength(6), { timeout: 4000 });
    expect(within(strip).getAllByRole("link").map((a) => a.textContent)).toEqual(["4 requests to decide", "2 offers in your Inbox", "1 conflict to resolve", "An import to check", "1 paused sync", "1 review proposal"]);
    expect(within(strip).getByRole("link", { name: "4 requests to decide" })).toHaveAttribute("href", "#/me/memories/project/3/requests");
    expect(within(strip).getByRole("link", { name: "1 conflict to resolve" })).toHaveAttribute("href", "#/me/memories/conflicts");
    expect(within(strip).getByRole("link", { name: "1 paused sync" })).toHaveAttribute("href", "#/me/memories/paused");
  });
  it("does not ask to check an import that was applied and waits for its machine", async () => {
    const applied = sync({ conflicts: vi.fn(async () => ({ ok: true, conflicts: [] })), waiting: vi.fn(async () => ({ ok: true, uploads: [{ id: "u1", kind: "import", reporterKey: "k", folderId: "f1", harness: "h", applied: true }] })) });
    const offers = { inbox: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, rows: [] })) };
    const review = { proposals: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, counts: { open: 0, decided: 0 }, rows: [] })) };
    window.location.hash = "#/me/memories/project/3";
    render(<MyMemoriesPage me={ME} brainOn api={withList()} access={access()} sync={applied as never} offers={offers as never} review={review as never} rev={0} accessRev={0} now={NOW} />);
    await table();
    await waitFor(() => expect(applied.folders).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: /Needs you in/ })).toBeNull();
  });
  it("is not there when nothing waits", async () => {
    const quiet = sync({ conflicts: vi.fn(async () => ({ ok: true, conflicts: [] })), waiting: vi.fn(async () => ({ ok: true, uploads: [] })) });
    const offers = { inbox: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, rows: [] })) };
    const review = { proposals: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, counts: { open: 0, decided: 0 }, rows: [] })) };
    window.location.hash = "#/me/memories/project/3";
    render(<MyMemoriesPage me={ME} brainOn api={withList()} access={access()} sync={quiet as never} offers={offers as never} review={review as never} rev={0} accessRev={0} now={NOW} />);
    await table();
    await waitFor(() => expect(review.proposals).toHaveBeenCalled());
    expect(screen.queryByRole("region", { name: /Needs you in/ })).toBeNull();
  });
});

describe("the row's Actions", () => {
  it("for a memory of yours: Open, Edit, Pin, Mark as checked, Share…, Vote up, Vote down… and a critical Delete…; Global has no Share…", async () => {
    show("#/me/memories/project/3", withList());
    const m = await menuOf("Prefer tabs");
    expect(m.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open", "Edit", "Unpin", "Mark as checked", "Share…", "Vote up", "Vote down…", "Delete…"]);
    expect(m.getByRole("menuitem", { name: "Delete…" })).toHaveClass("dng");
    cleanup();
    show("#/me/memories/global", withList([row({ projectId: null, mine: true, version: "v1" })]));
    expect((await menuOf("Prefer tabs")).getAllByRole("menuitem").map((i) => i.textContent)).not.toContain("Share…");
  });
  it("for another person's memory: Open, Copy to my memories, Vote up, Vote down… and Flag…", async () => {
    show("#/me/memories/project/3", withList());
    expect((await menuOf("Shared deploy")).getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open", "Copy to my memories", "Vote up", "Vote down…", "Flag…"]);
  });
  it("pins, marks checked, votes up and copies, and says so in a notice; Open and Edit go to the memory; a right click opens the menu", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(ID1, false));
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Mark as checked" }));
    await waitFor(() => expect(api.checked).toHaveBeenCalledWith(ID1));
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Vote up" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(ID1, "up"));
    fireEvent.click((await menuOf("Shared deploy")).getByRole("menuitem", { name: "Copy to my memories" }));
    await waitFor(() => expect(api.copy).toHaveBeenCalledWith(ID2));
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Edit" }));
    expect(window.location.hash).toBe(`#/me/memories/memory/${ID1}`);
    window.location.hash = "#/me/memories/project/3";
    const tr = await rowOf("Release notes");
    fireEvent.contextMenu(tr);
    expect(tr.querySelector("details")).toHaveProperty("open", true);
  });
  it("tells what a failed action was refused for", async () => {
    show("#/me/memories/project/3", withList(listRows(), { pin: vi.fn(async () => Promise.reject(new RespondError(403, { error: "This is a project memory", code: "not-a-maintainer" }))) }));
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Unpin" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This is a project memory");
  });
  it("offers Clear my flag… in place of Flag… on a memory the person flagged, and clears it with a reason", async () => {
    const rows = [...listRows().slice(0, 1), row({ id: ID2, kind: "project", name: "Shared deploy", state: "flagged", mine: false, myFlag: true })];
    const { api } = show("#/me/memories/project/3", withList(rows));
    const m = await menuOf("Shared deploy");
    expect(m.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Open", "Copy to my memories", "Vote up", "Vote down…", "Clear my flag…"]);
    fireEvent.click(m.getByRole("menuitem", { name: "Clear my flag…" }));
    const dlg = await screen.findByRole("dialog", { name: "Clear your flag on Shared deploy?" });
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "It was fixed in the build." } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Clear my flag" }));
    await waitFor(() => expect(api.clearMyFlag).toHaveBeenCalledWith(ID2, "It was fixed in the build."));
  });
  it("votes down from the row with the board's four reasons, Not relevant first chosen", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Vote down…" }));
    const vd = await screen.findByRole("dialog", { name: "Vote down Prefer tabs" });
    expect(within(vd).getAllByRole("radio")).toHaveLength(4);
    fireEvent.click(within(vd).getByRole("button", { name: "Vote down" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(ID1, "not-relevant"));
  });
  it("opens a list with a tag in the search from ?tag=, and a row opened from a search carries its words to the memory's page", async () => {
    show("#/me/memories/project/3?tag=style", withList());
    expect(await screen.findByLabelText("Search")).toHaveValue("#style");
    expect(viewOf("#/me/memories/project/3?tag=style")).toEqual({ view: "project", id: 3, preset: { tag: "style" } });
    expect(hashOf({ view: "project", id: 3, preset: { tag: "style" } })).toBe("#/me/memories/project/3?tag=style");
    expect(viewOf("#/me/memories/project/3?tag=Bad Tag")).toEqual({ view: "project", id: 3 });
    cleanup();
    show("#/me/memories/project/3", withList(listRows(), { search: vi.fn(async () => ({ ok: true as const, more: false, cursor: null, rows: [row({ id: ID1 })] })) }));
    await table();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "tabs" } });
    await waitFor(async () => expect(await names()).toEqual(["Prefer tabs"]));
    const link = (await table()).getByRole("link", { name: "Prefer tabs" });
    link.addEventListener("click", (e) => e.preventDefault(), { once: true });
    fireEvent.click(link);
    expect(marksOf(ID1)).toEqual(["tabs"]);
  });
  it("votes down with a reason, flags with the app's dialog, and deletes after asking, with an Undo", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    render(<NoticeProbe />);
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Vote down…" }));
    const vd = await screen.findByRole("dialog", { name: /Vote down/ });
    fireEvent.click(within(vd).getByRole("radio", { name: /Unsafe/ }));
    fireEvent.click(within(vd).getByRole("button", { name: "Vote down" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(ID1, "unsafe"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click((await menuOf("Shared deploy")).getByRole("menuitem", { name: "Flag…" }));
    const fl = await screen.findByRole("dialog");
    fireEvent.click(within(fl).getByRole("button", { name: "Flag" }));
    await waitFor(() => expect(api.flag).toHaveBeenCalledWith(ID2, "wrong"));
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Delete…" }));
    const del = await screen.findByRole("alertdialog", { name: "Delete Prefer tabs?" });
    expect(del).toHaveTextContent("Your agents stop getting it now.");
    fireEvent.click(within(del).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ID1, "v1"));
    expect(await within(screen.getByTestId("notices")).findByText(/in Recently deleted until/)).toBeInTheDocument();
    const undo = await screen.findByRole("button", { name: "Undo: restore them" });
    fireEvent.click(undo);
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(ID1));
  });
  it("says why an Undo pressed from the notice list after leaving the page did not restore", async () => {
    const api = withList(listRows(), { restore: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" }))) });
    show("#/me/memories/project/3", api);
    render(<Notices />);
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Delete…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "Delete Prefer tabs?" })).getByRole("button", { name: "Delete" }));
    const undo = await screen.findByRole("button", { name: "Undo: restore them" });
    act(() => {
      window.location.hash = "#/me/memories/trash";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(screen.queryByTestId("memory-list")).toBeNull());
    fireEvent.click(undo);
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent("No such memory"));
  });
  it("shares a memory with the project, or offers it to one member, and refuses to say Done when nothing went", async () => {
    const requests = { send: vi.fn(async () => ({ ok: true })), project: vi.fn(async () => Promise.reject(new Error("x"))) };
    const offers = { members: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, members: [{ id: 7, name: "Priya" }, { id: 8, name: "Sam" }] })), offer: vi.fn(async () => ({ ok: true })), inbox: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, rows: [] })) };
    window.location.hash = "#/me/memories/project/3";
    render(<MyMemoriesPage me={ME} brainOn api={withList()} access={access()} requests={requests as never} offers={offers as never} rev={0} accessRev={0} now={NOW} />);
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Share…" }));
    let dlg = await screen.findByRole("dialog", { name: "Share Prefer tabs" });
    expect(dlg).toHaveTextContent("Making it a project memory cannot be undone.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Make it a project memory" }));
    await waitFor(() => expect(requests.send).toHaveBeenCalledWith(3, { action: "add", sourceMemory: ID1, version: "v1" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click((await menuOf("Prefer tabs")).getByRole("menuitem", { name: "Share…" }));
    dlg = await screen.findByRole("dialog", { name: "Share Prefer tabs" });
    fireEvent.click(within(dlg).getByRole("radio", { name: /One member/ }));
    const who = await within(dlg).findByRole("combobox", { name: "Member of podium" });
    await waitFor(() => expect(who).toHaveValue("Priya"));
    fireEvent.click(who);
    fireEvent.click(within(dlg).getByRole("option", { name: "Sam" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Share 1 with Sam" }));
    await waitFor(() => expect(offers.offer).toHaveBeenCalledWith(ID1, 8, "v1"));
  });
});

describe("the selected rows", () => {
  const pick = async (...ns: string[]) => {
    for (const n of ns) fireEvent.click(within(await rowOf(n)).getByRole("checkbox", { name: `Select ${n}` }));
  };
  it("selects rows and all on the page, says how many and how many are other people's, and clears the selection", async () => {
    show("#/me/memories/project/3", withList());
    await table();
    expect(screen.queryByRole("region", { name: "Selected memories" })).toBeNull();
    await pick("Prefer tabs", "Shared deploy");
    const bar = screen.getByRole("region", { name: "Selected memories" });
    expect(bar).toHaveTextContent("2 selected, 1 of them other people's");
    expect(within(bar).getAllByRole("button").map((b) => b.textContent)).toEqual(["Add tags…", "Remove tags…", "Share…", "Delete…", "Clear selection"]);
    expect(within(bar).getByRole("button", { name: "Add tags…" })).toHaveAccessibleDescription("Adds tags to the ones that are yours. Each gets a new version.");
    fireEvent.click(within(bar).getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("region", { name: "Selected memories" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 3 on this page" }));
    expect(screen.getByRole("region", { name: "Selected memories" })).toHaveTextContent("3 selected");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all 3 on this page" }));
    expect(screen.queryByRole("region", { name: "Selected memories" })).toBeNull();
  });
  it("adds tags to the ones that are yours, skipping the others and the project memories, with a new version each", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    await table();
    await pick("Prefer tabs", "Shared deploy", "Release notes");
    fireEvent.click(screen.getByRole("button", { name: "Add tags…" }));
    const dlg = await screen.findByRole("dialog", { name: /Add tags/ });
    expect(dlg).toHaveTextContent("To 1 memory of yours");
    expect(dlg).toHaveTextContent("Skipped, 1 memory: other people's. Only an owner changes a memory's tags.");
    expect(dlg).toHaveTextContent("Skipped, 1 memory: project memories.");
    const add = within(dlg).getByRole("button", { name: "Add to 1" });
    const input = within(dlg).getByRole("combobox", { name: "Tags for the selected memories" });
    fireEvent.click(add);
    expect(dlg).toHaveTextContent("Type a tag first.");
    fireEvent.change(input, { target: { value: "Bad!" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("“bad!” has “!”");
    fireEvent.change(input, { target: { value: "review" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(add);
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(ID1, { version: "v1", tags: ["style", "api", "review"] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
  it("removes tags, each with how many it is on, and only after one is chosen", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    await table();
    await pick("Prefer tabs");
    fireEvent.click(screen.getByRole("button", { name: "Remove tags…" }));
    const dlg = await screen.findByRole("dialog", { name: /Remove tags/ });
    expect(within(dlg).getByRole("button", { name: "Remove" })).toBeDisabled();
    fireEvent.click(within(dlg).getByRole("checkbox", { name: /api/ }));
    expect(dlg).toHaveTextContent("on 1");
    fireEvent.click(within(dlg).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(ID1, { version: "v1", tags: ["style"] }));
  });
  it("deletes the ones that are yours and says which it skips", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    await table();
    await pick("Prefer tabs", "Shared deploy");
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    const dlg = await screen.findByRole("alertdialog", { name: "Delete 1 memory?" });
    expect(dlg).toHaveTextContent("Skipped, 1 memory: other people's. Flag one instead if it is wrong.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Delete 1" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(ID1, "v1"));
  });
  it("shares the ones that are yours with one member, and tells when none can be shared", async () => {
    const offers = { members: vi.fn(async () => ({ ok: true, project: { id: 3, name: "podium" }, members: [{ id: 7, name: "Priya" }] })), offer: vi.fn(async () => ({ ok: true })), inbox: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, rows: [] })) };
    window.location.hash = "#/me/memories/project/3";
    render(<MyMemoriesPage me={ME} brainOn api={withList()} access={access()} offers={offers as never} rev={0} accessRev={0} now={NOW} />);
    await table();
    await pick("Prefer tabs", "Release notes");
    fireEvent.click(screen.getByRole("button", { name: "Share…" }));
    const dlg = await screen.findByRole("dialog", { name: "Share the selected memories" });
    expect(dlg).toHaveTextContent("Skipped, 1 memory: project memories already.");
    fireEvent.click(within(dlg).getByRole("radio", { name: /One member/ }));
    await waitFor(() => expect(within(dlg).getByRole("button", { name: "Share 1 with Priya" })).toBeEnabled());
    fireEvent.click(within(dlg).getByRole("button", { name: "Share 1 with Priya" }));
    await waitFor(() => expect(offers.offer).toHaveBeenCalledWith(ID1, 7, "v1"));
    render(<NoticeCorner />);
    expect(await screen.findByRole("link", { name: "See sent offers" })).toHaveAttribute("href", "#/me/memories/inbox/sent");
  });
});

describe("the tags of a row, in place", () => {
  it("opens the editor from + Tag, adds with a space, comma or Enter, takes the last off with Backspace, saves a new version and cancels with Escape", async () => {
    const { api } = show("#/me/memories/project/3", withList());
    const tr = await rowOf("Prefer tabs");
    expect(within(tr).queryByRole("button", { name: /add or remove tags/ })).not.toBeNull();
    expect(within(await rowOf("Shared deploy")).queryByRole("button", { name: /Add a tag/ })).toBeNull();
    fireEvent.click(within(tr).getByRole("button", { name: "Tag: add or remove tags for Prefer tabs" }));
    const input = within(tr).getByRole("combobox", { name: "Tags for Prefer tabs" });
    expect(tr).toHaveTextContent("2 of 10");
    expect(tr).toHaveTextContent("Space, comma or Enter adds a tag.");
    fireEvent.change(input, { target: { value: "do" } });
    expect(within(tr).getByRole("option", { name: /docs/ })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "brand-new" } });
    expect(within(tr).getByRole("option", { name: /New tag brand-new/ })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "," });
    fireEvent.change(input, { target: { value: "Bad!" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await within(tr).findByRole("alert")).toHaveTextContent("has “!”");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(within(tr).queryByRole("alert")).toBeNull();
    fireEvent.change(input, { target: { value: "style" } });
    fireEvent.keyDown(input, { key: " " });
    expect(await within(tr).findByRole("alert")).toHaveTextContent("style is already a tag here.");
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: "Backspace" });
    // What is left is what it began with: nothing is saved, and the editor closes.
    fireEvent.click(within(tr).getByRole("button", { name: "Save tags" }));
    await waitFor(() => expect(within(tr).queryByRole("combobox")).toBeNull());
    expect(api.edit).not.toHaveBeenCalled();
  });
  it("saves what was typed, refuses with the server's words, and Escape cancels", async () => {
    const edit = vi.fn(async () => Promise.reject(new RespondError(409, { error: "The memory has a newer version", code: "version-mismatch" })));
    show("#/me/memories/project/3", withList(listRows(), { edit }));
    const tr = await rowOf("Prefer tabs");
    fireEvent.click(within(tr).getByRole("button", { name: "Tag: add or remove tags for Prefer tabs" }));
    const input = within(tr).getByRole("combobox", { name: "Tags for Prefer tabs" });
    fireEvent.change(input, { target: { value: "extra" } });
    fireEvent.click(within(tr).getByRole("button", { name: "Save tags" }));
    expect(await within(tr).findByRole("alert")).toHaveTextContent("newer version");
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(within(tr).queryByRole("combobox")).toBeNull();
    expect(edit).toHaveBeenCalledWith(ID1, { version: "v1", tags: ["style", "api", "extra"] });
  });
  it("says 10 of 10 when a memory holds the most, and a tag button lists the memories that have it", async () => {
    const full = Array.from({ length: 10 }, (_, i) => `t${i}`);
    show("#/me/memories/project/3", withList([row({ mine: true, version: "v1", tags: full })]));
    const tr = await rowOf("Prefer tabs");
    fireEvent.click(within(tr).getByRole("button", { name: "Show memories tagged t3" }));
    expect(screen.getByLabelText("Search")).toHaveValue("#t3");
    fireEvent.click(within(tr).getByRole("button", { name: "Tag: add or remove tags for Prefer tabs" }));
    expect(tr).toHaveTextContent("10 of 10 tags, the most a memory holds. Remove one to add another.");
    const input = within(tr).getByRole("combobox");
    fireEvent.change(input, { target: { value: "more" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await within(tr).findByRole("alert")).toHaveTextContent("at most 10 tags");
    fireEvent.change(input, { target: { value: "x".repeat(41) } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.click(within(tr).getByRole("button", { name: "Remove tag t0" }));
    expect(tr).toHaveTextContent("9 of 10");
  });
});

describe("Rename project", () => {
  it("opens a dialog with the name rule, keeps it open with the server's words under the field when the name is wrong, and renames", async () => {
    const renameProject = vi.fn(async (_id: number, name: string) => (name === "bad name" ? Promise.reject(new RespondError(400, { error: "A project name is letters, digits and hyphens, at most 60.", code: "invalid" })) : { ok: true as const, id: 3, name }));
    const api = withList(listRows(), { renameProject });
    show("#/me/memories/project/3", api);
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Rename project" }));
    const dlg = await screen.findByRole("dialog", { name: "Rename podium" });
    expect(dlg).toHaveTextContent("Letters, digits and hyphens, at most 60. Everyone in the project sees the new name.");
    const field = within(dlg).getByLabelText("Project name");
    fireEvent.change(field, { target: { value: "bad name" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Rename" }));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("letters, digits and hyphens");
    expect(field).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(field, { target: { value: "podium-shop" } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(renameProject).toHaveBeenLastCalledWith(3, "podium-shop"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect((api.overview as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1));
  });
});

describe("the Project log a maintainer who is not an Admin reads (#1433)", () => {
  it("shows the button and the alert lines on the project page, and opens the log with a way back", async () => {
    const alertRow = { source: "alert" as const, seq: 1, t: NOW - 60_000, via: "self", groupId: null, groupName: null, personId: 9, personName: "Dana", byId: null, byName: "Dana", gainedAt: NOW - 120_000, reads: 1, memories: 2, head: "Dana (an Admin) joined and read 2 memories.", rest: "It avoids the normal read notice.", text: "x", active: true };
    const accessApi = { record: vi.fn(async (..._a: unknown[]) => ({ ok: true as const, serverTime: NOW, project: "podium", total: 1, page: 1, pageSize: 25, rows: [alertRow as unknown as ProjectRecordLine], asks: { total: 0, page: 1, pageSize: 25, rows: [] } })) };
    show("#/me/memories/project/3", fakeApi(), ME, { accessApi });
    expect(await screen.findByText(/Dana \(an Admin\) joined and read 2 memories/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("project-log-button"));
    expect(window.location.hash).toBe("#/me/memories/project/3/log");
    cleanup();
    show("#/me/memories/project/3/log", fakeApi(), ME, { accessApi });
    expect(await screen.findByRole("heading", { level: 1, name: "podium: log" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "podium" })).toHaveAttribute("href", "#/me/memories/project/3");
  });
  it("is not offered to a person who is not a maintainer, nor to an Admin, who reads it in Admin", async () => {
    const accessApi = access();
    show("#/me/memories/project/5", fakeApi(), ME, { accessApi });
    await screen.findByText("No memories yet").catch(() => undefined);
    expect(screen.queryByTestId("project-log-button")).toBeNull();
    cleanup();
    show("#/me/memories/project/3", fakeApi(), { ...ME, admin: true }, { accessApi });
    await screen.findByTestId("memory-list");
    expect(screen.queryByTestId("project-log-button")).toBeNull();
    expect(accessApi.record).not.toHaveBeenCalled();
  });
});

describe("a memory's page", () => {
  const id = "11111111-1111-1111-1111-111111111111";

  describe("the Source panel of a memory made from a pin (#1515)", () => {
    const PIN_AT = new Date(2026, 11, 11, 10, 12).getTime();
    const GONE_AT = new Date(2026, 11, 15, 9, 5).getTime();
    const page = (over: Partial<MemoryDetail["memory"]>) => fakeApi({ get: vi.fn(async () => detail(over)) });

    it("while pinned: where, who pinned it and when, a way to the message, and Delete off with its reason in words beside it", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "dm:person:4|s-rc", at: PIN_AT, removedAt: null }, sourceWhere: "release-cutter, your agent", heldByPin: true, pinnedBy: { id: 4, name: "Ed", at: PIN_AT } }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(within(panel).getByRole("heading", { name: "Source" })).toBeInTheDocument();
      expect(panel).toHaveTextContent("It is pinned, so the pin and the memory live and end together.");
      expect(panel).toHaveTextContent("Made fromA pinned message in release-cutter, your agent");
      expect(panel).toHaveTextContent("Pinned byYou, Dec 11, 10:12 AM");
      const open = within(panel).getByRole("link", { name: "Open the message" });
      expect(open.getAttribute("href")).toBe(`#/chat?thread=${encodeURIComponent("dm:person:4|s-rc")}&at=${PIN_AT}&name=${encodeURIComponent("release-cutter, your agent").replace(/%20/g, "+")}`);
      const del = screen.getByTestId("memory-delete");
      expect(del).toHaveAttribute("aria-disabled", "true");
      expect(del).not.toBeDisabled();
      expect(del).not.toHaveAttribute("title");
      expect(del).toHaveAccessibleDescription("This memory is pinned in release-cutter, your agent. Unpin the message to delete the memory.");
      expect(screen.getByTestId("memory-delete-why")).toBeVisible();
    });

    it("names another person who pinned it", async () => {
      show(`#/me/memories/memory/${id}`, page({ kind: "project", source: { messageId: "m1", thread: "gch:3", at: PIN_AT, removedAt: null }, sourceWhere: "the group channel crew", heldByPin: true, pinnedBy: { id: 9, name: "Sam", at: PIN_AT } }));
      expect(await screen.findByTestId("memory-source-panel")).toHaveTextContent("Pinned bySam, Dec 11, 10:12 AM");
    });

    it("after the chat is removed: the Chat removed badge and the date, and Delete is on again", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "dm:person:4|s-sam", at: PIN_AT, removedAt: GONE_AT }, sourceWhere: "a Direct Message with Sam Reyes", heldByPin: false }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("The conversation is gone, so nothing pins it any more.");
      const badge = within(panel).getByTestId("memory-chat-removed");
      expect(badge).toHaveClass("badge", "off");
      expect(badge.querySelector("svg")).not.toBeNull();
      expect(panel).toHaveTextContent("Pinned byYou, Dec 11, 10:12 AM");
      expect(panel).toHaveTextContent("ReleasedDec 15, 9:05 AM, when the conversation was deleted for good");
      expect(within(panel).queryByRole("link", { name: "Open the message" })).toBeNull();
      expect(screen.getByTestId("memory-delete")).not.toHaveAttribute("aria-disabled");
      expect(screen.queryByTestId("memory-delete-why")).toBeNull();
    });

    it("unpinned: no longer pinned, and the message can still be opened", async () => {
      show(`#/me/memories/memory/${id}`, page({ source: { messageId: "m1", thread: "public", at: PIN_AT, removedAt: null }, sourceWhere: "General", heldByPin: false, shared: true }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("Made fromA pinned message in General. Its members read it");
      expect(panel).toHaveTextContent("StatusNo longer pinned");
      expect(within(panel).getByRole("link", { name: "Open the message" })).toBeInTheDocument();
    });

    it("to a reader who does not read the conversation, only that it came from a pin (#1647)", async () => {
      show(`#/me/memories/memory/${id}`, page({ kind: "project", mine: false, source: { removedAt: null }, heldByPin: true }));
      const panel = await screen.findByTestId("memory-source-panel");
      expect(panel).toHaveTextContent("Made fromA pinned message in a conversation you do not read");
      expect(panel).not.toHaveTextContent("Pinned by");
      expect(within(panel).queryByRole("link")).toBeNull();
    });
  });

  it("draws the text as Markdown from text nodes: paragraphs, headings, lists, bold, code and [[links]] as buttons, never markup", async () => {
    const body = "# Why\n**Bold** and `code` and <b>never markup</b>\n- one\n  - nested\n- two\n1. first\nSee [[Other]] and [[id:22222222-2222-2222-2222-222222222222]] and [[unknown]].";
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ body })) }));
    const text = await screen.findByTestId("memory-body");
    expect(text).toHaveTextContent("<b>never markup</b>");
    expect(text.querySelector("h3, h4, h5")).toHaveTextContent("Why");
    expect(text.querySelector("strong")).toHaveTextContent("Bold");
    expect(text.querySelector("code")).toHaveTextContent("code");
    expect(text.querySelectorAll("ul li")).toHaveLength(3);
    expect(text.querySelector("li.md-sub")).toHaveTextContent("nested");
    expect(text.querySelectorAll("ol li")).toHaveLength(1);
    const links = within(text).getAllByRole("button", { name: "Other" });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]!);
    expect(window.location.hash).toBe("#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    expect(text).toHaveTextContent("unknown");
    expect(screen.getByText(`${body.length} of 10,000 characters`)).toBeInTheDocument();
  });

  it("has the board's header: the back link, the badges with Active beside Flagged, the notices in one panel and the action row with the votes at the right", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ state: "flagged", pinned: true }, { flags: 2, flagsToHide: 3 })) }));
    expect(await screen.findByRole("link", { name: /All memories in podium/ })).toHaveAttribute("href", "#/me/memories/project/3");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Prefer tabs");
    const badges = document.querySelector(".mm-badges")!;
    expect(badges).toHaveTextContent("PersonalActive2 Flaggedfeedback");
    expect(badges).toHaveTextContent("Pinned");
    expect(screen.getByTestId("flagged-bar")).toHaveTextContent("Flagged. Someone reported it as unsafe or wrong. Agents still get it, marked as flagged, until an Admin confirms the flag or 3 people flag it.");
    const row = screen.getByRole("group", { name: "Actions on this memory" });
    expect(within(row).getAllByRole("button").map((b) => b.textContent?.trim())).toEqual(["Edit", "Share…", "Mark as checked", "Unpin", "Change project…", "Delete…", "Vote up", "Vote down…"]);
    expect(within(row).getByRole("button", { name: "Edit" })).toHaveClass("pri");
    expect(within(row).getByRole("button", { name: "Unpin" })).toHaveAttribute("aria-pressed", "true");
    expect(within(row).getByRole("button", { name: "Vote up" })).toHaveAttribute("aria-pressed", "false");
  });

  it("calls a Global memory Global, offers no Share… and gives it the (i) tip", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ project: null })) }));
    expect(await screen.findByRole("link", { name: /All memories in Global/ })).toBeInTheDocument();
    expect(document.querySelector(".mm-badges")).toHaveTextContent("Global");
    expect(screen.queryByRole("button", { name: "Share…" })).toBeNull();
    expect(screen.getByRole("button", { name: "About a Global memory" })).toHaveClass("mm-info");
    expect(screen.getByText("Who reads it").nextSibling).toHaveTextContent("You and your agents, in every project");
  });

  it("draws the sections: Text with its count, Resources, History, Log in the main column and Tags, Details and Linked memories beside it", async () => {
    show(`#/me/memories/memory/${id}`);
    await screen.findByTestId("memory-body");
    const heads = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(heads).toEqual(["Text", "Resources", "History", "Log", "Tags", "Details", "Linked memories"]);
    expect(screen.getByText(/^Changed /, { selector: ".hint" })).toBeInTheDocument();
    expect(screen.getByText("1 of 10. Longer references an agent opens only when it needs them.")).toBeInTheDocument();
    const details = screen.getByRole("heading", { name: "Details" }).closest("section")!;
    expect(within(details).getAllByRole("term").map((t) => t.textContent)).toEqual(["Project", "Type", "Who reads it", "Written by", "Changed", "Weight", "Votes", "Last checked", "Last used", "Pinned", "References", "ID"]);
    expect(within(details).getByText("Written by").nextSibling).toHaveTextContent("Your agent worker");
    expect(within(details).getByText("Votes").nextSibling).toHaveTextContent("0 up, 0 down");
    expect(within(details).getByText("Pinned").nextSibling).toHaveTextContent("NoA pinned memory leads your lists, and is also written to folders that sync pinned only.");
    expect(within(details).getByText("Last checked").nextSibling).toHaveTextContent("NeverMark as checked when you confirm it is still true.");
    expect(within(details).getByText("Weight").nextSibling).toHaveTextContent("Higher comes first in searches. Votes and use raise it.");
    // The quiet words of the lists (the board): a date without its year, and "Never" with its capital.
    expect(within(details).getByText("Changed").nextSibling!.textContent).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);
    expect(within(details).getByText("Last used").nextSibling!.textContent).toMatch(/^(Never|.+ ago|yesterday|last week|last month)$/);
    expect(screen.getByRole("link", { name: "Other" })).toHaveAttribute("href", "#/me/memories/memory/22222222-2222-2222-2222-222222222222");
    expect(screen.getByText("Related")).toBeInTheDocument();
  });

  it("gives a project memory the rows Added by and Members see, and its maintainers the log", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ kind: "project", project: { id: 3, name: "podium" } })) }));
    await screen.findByTestId("memory-body");
    const details = screen.getByRole("heading", { name: "Details" }).closest("section")!;
    expect(within(details).getByText("Added by").nextSibling).toHaveTextContent("worker");
    expect(within(details).getByText("Members see").nextSibling).toHaveTextContent("The current version");
    expect(within(details).queryByText("Owner")).toBeNull();
    expect(within(details).queryByText("Maintainers")).toBeNull();
  });

  it("marks the words of the search the memory was opened from, and clears the marks", async () => {
    holdMarks(id, ["tabs"]);
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ body: "Use tabs." })) }));
    const bar = await screen.findByText(/Showing your search/);
    expect(bar.closest(".warnbar")).toHaveTextContent("Showing your search, “tabs”, marked in the text.");
    expect(screen.getByTestId("memory-body").querySelector("mark.mm-hit")).toHaveTextContent("tabs");
    fireEvent.click(screen.getByRole("button", { name: "Clear the marks" }));
    expect(screen.queryByText(/Showing your search/)).toBeNull();
    expect(screen.getByTestId("memory-body").querySelector("mark")).toBeNull();
  });

  it("says who is reading it in the red notice while an Admin reads, and only then", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({}, { adminReading: [{ admin: "Dana (an Admin)", since: NOW, until: NOW + 30_000 }] })) }));
    expect(await screen.findByTestId("memory-reading-notice")).toHaveTextContent("Dana (an Admin) (an Admin, not a member) is reading this memory");
    cleanup();
    show(`#/me/memories/memory/${id}`);
    await screen.findByTestId("memory-body");
    expect(screen.queryByTestId("memory-reading-notice")).toBeNull();
  });

  it("edits in place from the version it opened: counts, the tag editor, [[title]] saved as an ID, and says an agent's newer version was not overwritten", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ body: "See [[id:22222222-2222-2222-2222-222222222222]].", tags: ["style"] })) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "Text" })).toHaveValue("See [[Other]].");
    expect(screen.getByLabelText("Title").closest(".f")).toHaveTextContent("11 of 120 characters");
    expect(screen.getByLabelText("Description").closest(".f")).toHaveTextContent("12 of 300 characters");
    expect(screen.getByText(/Write \[\[title\]\] to link another memory/)).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "Use spaces. See [[other]]." } });
    const tags = screen.getByRole("combobox", { name: /tag/i });
    fireEvent.change(tags, { target: { value: "tabs" } });
    fireEvent.keyDown(tags, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, expect.objectContaining({ version: "v1", body: "Use spaces. See [[id:22222222-2222-2222-2222-222222222222]].", tags: ["style", "tabs"] })));
    expect(await within(await screen.findByTestId("notices")).findByText(/Saved as a new version\. The old one is in History\./)).toBeInTheDocument();
    cleanup();
    const same = fakeApi({ edit: vi.fn(async () => ({ ok: true, id, version: "v1", changed: false })) });
    show(`#/me/memories/memory/${id}`, same);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await within(await screen.findByTestId("notices")).findByText(/Nothing was different, so no version was made\./)).toBeInTheDocument();
    cleanup();
    const stale = fakeApi({ edit: vi.fn(async () => Promise.reject(new RespondError(409, { error: "newer", code: "version-mismatch" }))) });
    show(`#/me/memories/memory/${id}`, stale);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("changed this memory after you opened it");
    expect(stale.get).toHaveBeenCalledTimes(2);
  });

  it("refuses a form that is empty or over a limit, in the board's words, and keeps it open", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "d".repeat(301) } });
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("Give the memory a title.")).toBeInTheDocument();
    expect(screen.getByText("The description has 301 characters. The most is 300.")).toBeInTheDocument();
    expect(screen.getByText("Write the text.")).toBeInTheDocument();
    expect(screen.getByLabelText("Description").closest(".f")).toHaveTextContent("301 of 300 characters. Over the limit");
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "t".repeat(121) } });
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: "x".repeat(10_001) } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("The title has 121 characters. The most is 120.")).toBeInTheDocument();
    expect(screen.getByText("The text has 10,001 characters. The most is 10,000.")).toBeInTheDocument();
    expect(api.edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("form", { name: "Edit this memory" })).toBeNull();
  });

  it("limits a Global memory to the user and feedback types", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ project: null })) }));
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(within(screen.getByLabelText("Type")).getAllByRole("option").map((o) => o.textContent)).toEqual(["user", "feedback"]);
  });

  it("marks it checked, pins it with Unpin in the notice, and says each in the lower-right stack, never as loose text", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as checked" }));
    await waitFor(() => expect(api.checked).toHaveBeenCalledWith(id));
    const notices = await screen.findByTestId("notices");
    expect(notices).toHaveTextContent("Marked as checked. Prefer tabs is confirmed as still true today.");
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(id, true));
    await waitFor(() => expect(notices).toHaveTextContent("Pinned. Prefer tabs leads your lists, and is written to folders that sync pinned only."));
    fireEvent.click(within(notices).getByRole("button", { name: "Unpin" }));
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(id, false));
    expect(screen.queryByText("Pinned. It leads your lists.")).toBeNull();
  });

  it("says Unpinned with Pin again when it was pinned", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ pinned: true })) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Unpin" }));
    const notices = await screen.findByTestId("notices");
    await waitFor(() => expect(notices).toHaveTextContent("Unpinned. Prefer tabs no longer leads your lists, and is no longer written to folders that sync pinned only."));
    expect(within(notices).getByRole("button", { name: "Pin again" })).toBeInTheDocument();
  });

  it("votes up and takes it back, as toggles", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Vote up" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(id, "up"));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Promoted. Prefer tabs moves up in searches.");
    cleanup();
    resetNoticeBoard();
    const voted = fakeApi({ get: vi.fn(async () => detail({}, { votes: { mine: { reason: "up", t: NOW }, up: 1, down: 0, count: 1, uses: 0 } })) });
    show(`#/me/memories/memory/${id}`, voted);
    render(<Notices />);
    const up = await screen.findByRole("button", { name: "Vote up" });
    expect(up).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(up);
    await waitFor(() => expect(voted.withdrawVote).toHaveBeenCalledWith(id));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Vote taken back. What is left of your vote is taken back.");
  });

  it("asks why in Vote down: four reasons in the board's words, Unsafe also flags it, and a pressed Vote down takes the vote back", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Vote down…" }));
    const dlg = await screen.findByRole("dialog", { name: "Vote down Prefer tabs" });
    const reasons = within(dlg).getAllByRole("radio");
    expect(reasons.map((r) => (r as HTMLInputElement).value)).toEqual(["wrong", "outdated", "unsafe", "not-relevant"]);
    expect(within(dlg).getByRole("radio", { name: /Not relevant/ })).toBeChecked();
    expect(dlg).toHaveTextContent("It could lead an agent to do harm. This also flags it.");
    expect(dlg).toHaveTextContent("Fine, but not useful here. It counts for less.");
    fireEvent.click(within(dlg).getByRole("radio", { name: /Unsafe/ }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Vote down" }));
    await waitFor(() => expect(api.vote).toHaveBeenCalledWith(id, "unsafe"));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Voted down. It moves down in searches, and it is flagged.");
    cleanup();
    const down = fakeApi({ get: vi.fn(async () => detail({}, { votes: { mine: { reason: "wrong", t: NOW }, up: 0, down: 1, count: 1, uses: 0 } })) });
    show(`#/me/memories/memory/${id}`, down);
    const pressed = await screen.findByRole("button", { name: "Vote down…" });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pressed);
    await waitFor(() => expect(down.withdrawVote).toHaveBeenCalledWith(id));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says a vote down that was refused, and a Not relevant one counts lightly", async () => {
    const api = fakeApi({ vote: vi.fn(async () => Promise.reject(new RespondError(429, { error: "Too many votes", code: "rate" }))) });
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Vote down…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Vote down" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many votes");
    cleanup();
    resetNoticeBoard();
    show(`#/me/memories/memory/${id}`);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Vote down…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Vote down" }));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Counted lightly");
  });

  it("changes the project in a search to pick, with Cancel, and Global only for a user or feedback memory", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Change project…" }));
    let dlg = await screen.findByRole("dialog", { name: "Change the project of Prefer tabs" });
    expect(dlg).toHaveTextContent("Only your own personal memory can change project. Agents in podium stop getting it. The move is recorded in its history.");
    expect(dlg).not.toHaveTextContent("Global holds only");
    const box = within(dlg).getByRole("combobox", { name: "Move it to" });
    expect(box).toHaveValue("shop");
    fireEvent.click(box);
    expect(within(dlg).getAllByRole("option").map((o) => o.textContent)).toEqual(["shop", "Global"]);
    fireEvent.click(within(dlg).getByRole("option", { name: "Global" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Move" }));
    await waitFor(() => expect(api.move).toHaveBeenCalledWith(id, null));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Moved. Prefer tabs is in Global now.");
    cleanup();
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ type: "reference" })) }));
    fireEvent.click(await screen.findByRole("button", { name: "Change project…" }));
    dlg = await screen.findByRole("dialog", { name: "Change the project of Prefer tabs" });
    expect(dlg).toHaveTextContent("Global holds only user and feedback memories.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks before it deletes, with the day it waits until, sends the version it saw, and goes to Recently deleted", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    const dlg = await screen.findByRole("alertdialog", { name: "Delete Prefer tabs?" });
    expect(dlg).toHaveTextContent("Your agents stop getting it now. It waits in Recently deleted, with its text, until");
    expect(dlg).toHaveTextContent("You can read it and restore it there until then.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(api.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith(id, "v1"));
    await waitFor(() => expect(window.location.hash).toBe("#/me/memories/trash"));
  });

  it("offers Undo: restore it after a delete, and says it is restored", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const notices = await screen.findByTestId("notices");
    await waitFor(() => expect(notices).toHaveTextContent("Prefer tabs is in Recently deleted until"));
    fireEvent.click(within(notices).getByRole("button", { name: "Undo: restore it" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(id));
    await waitFor(() => expect(notices).toHaveTextContent("Prefer tabs is back in podium."));
  });
  it("says why an Undo that was refused did not restore", async () => {
    const api = fakeApi({ restore: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" }))) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    fireEvent.click(await within(await screen.findByTestId("notices")).findByRole("button", { name: "Undo: restore it" }));
    expect(await screen.findByTestId("notices")).toHaveTextContent("No such memory");
  });

  it("shows a deleted memory with the day it is gone and a Restore", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", endsAt: NOW + 29 * DAY })) });
    show(`#/me/memories/memory/${id}`, api);
    expect(await screen.findByText(/Deleted\. Gone for good on/)).toHaveTextContent("in 29 days");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(id));
  });

  it("reads a project memory of a project the person does not maintain: Copy to my memories, Suggest a change and Flag, and the votes at the right", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ kind: "project", project: { id: 5, name: "shop" } })) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    expect(await screen.findByRole("button", { name: "Suggest a change…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Vote up" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Log" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Copy to my memories" }));
    await waitFor(() => expect(api.copy).toHaveBeenCalledWith(id));
    const notice = await screen.findByTestId("notices");
    await waitFor(() => expect(notice).toHaveTextContent("Copied to your memories. Your own personal copy of Prefer tabs is in shop. worker's later changes do not reach it."));
    expect(within(notice).getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/memory/x");
  });

  it("clears the reader's own flag with a reason of 10 to 500 characters, and says so", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ kind: "project", project: { id: 5, name: "shop" }, state: "flagged" }, { flags: 1, canClearMyFlag: true })) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    fireEvent.click(await screen.findByRole("button", { name: "Clear my flag…" }));
    expect(screen.queryByRole("button", { name: /^Flag…/ })).toBeNull();
    const dlg = await screen.findByRole("dialog", { name: "Clear your flag on Prefer tabs?" });
    expect(dlg).toHaveTextContent("Your flag is cleared, and the weight it took is given back.");
    const go = within(dlg).getByRole("button", { name: "Clear my flag" });
    expect(go).toHaveAttribute("aria-disabled", "true");
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "Fixed" } });
    expect(dlg).toHaveTextContent("5 characters, 5 more needed (10 to 500)");
    expect(within(dlg).getByRole("alert")).toHaveTextContent("Say why in at least 10 characters.");
    fireEvent.click(go);
    expect(api.clearMyFlag).not.toHaveBeenCalled();
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "The key was fixed in build.yml." } });
    expect(dlg).toHaveTextContent("31 of 500 characters");
    fireEvent.click(go);
    await waitFor(() => expect(api.clearMyFlag).toHaveBeenCalledWith(id, "The key was fixed in build.yml."));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Flag cleared. Prefer tabs is Active again. The reason is in its log.");
  });

  it("clears every flag of one's own personal memory, and says what was refused", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail({ state: "flagged" }, { flags: 2, flagsToHide: 3, canClearFlags: true })), clearFlags: vi.fn(async () => Promise.reject(new RespondError(403, { error: "Only a maintainer clears flags", code: "not-a-maintainer" }))) });
    show(`#/me/memories/memory/${id}`, api);
    fireEvent.click(await screen.findByRole("button", { name: "Clear flags" }));
    const dlg = await screen.findByRole("dialog", { name: "Clear the flags on Prefer tabs?" });
    expect(dlg).toHaveTextContent("Every flag on it is cleared, and the weight the flags took is given back.");
    fireEvent.change(within(dlg).getByLabelText("Reason (required)"), { target: { value: "None of them applies now." } });
    fireEvent.click(within(dlg).getByRole("button", { name: "Clear the flags" }));
    await waitFor(() => expect(api.clearFlags).toHaveBeenCalledWith(id, "None of them applies now."));
    expect(await within(dlg).findByRole("alert")).toHaveTextContent("The flags were not cleared. Only a maintainer clears flags");
  });

  it("offers Resources: opens one as Markdown, adds, edits and deletes with a confirmation, each a new version", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    const sec = (await screen.findByRole("heading", { name: "Resources" })).closest("section")!;
    expect(within(sec).getByText("13 of 8,000 characters")).toBeInTheDocument();
    fireEvent.click(within(sec).getByRole("button", { name: "Open" }));
    expect(document.getElementById("rb-r1")).toHaveTextContent("resource text");
    fireEvent.click(within(sec).getByRole("button", { name: "Hide" }));
    expect(document.getElementById("rb-r1")).toBeNull();
    fireEvent.click(within(sec).getByRole("button", { name: /Add a resource/ }));
    fireEvent.click(within(sec).getByRole("button", { name: "Add resource" }));
    expect(within(sec).getByText("Give the resource a name.")).toBeInTheDocument();
    expect(within(sec).getByText("Write the content.")).toBeInTheDocument();
    fireEvent.change(within(sec).getByLabelText("Name"), { target: { value: "notes" } });
    fireEvent.change(within(sec).getByLabelText("Content"), { target: { value: "x" } });
    fireEvent.click(within(sec).getByRole("button", { name: "Add resource" }));
    expect(within(sec).getByText("This memory already has a resource with that name.")).toBeInTheDocument();
    fireEvent.change(within(sec).getByLabelText("Name"), { target: { value: "bad name" } });
    fireEvent.click(within(sec).getByRole("button", { name: "Add resource" }));
    expect(within(sec).getByText("Use letters, digits, ., _ and - in a name.")).toBeInTheDocument();
    fireEvent.change(within(sec).getByLabelText("Name"), { target: { value: "checklist" } });
    fireEvent.change(within(sec).getByLabelText("Content"), { target: { value: "y".repeat(8_001) } });
    fireEvent.click(within(sec).getByRole("button", { name: "Add resource" }));
    expect(within(sec).getByText("The content has 8,001 characters. The most is 8,000.")).toBeInTheDocument();
    fireEvent.change(within(sec).getByLabelText("Content"), { target: { value: "- one" } });
    fireEvent.click(within(sec).getByRole("button", { name: "Add resource" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, { version: "v1", resources: [{ id: "r1", name: "notes", description: "more", content: "resource text" }, { name: "checklist", description: "", content: "- one" }] }));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Resource added. checklist. That is a new version of the memory.");
    fireEvent.click(within(sec).getByRole("button", { name: "Edit notes" }));
    fireEvent.change(within(sec).getByLabelText("Content"), { target: { value: "changed" } });
    fireEvent.click(within(sec).getByRole("button", { name: "Save resource" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, { version: "v1", resources: [{ id: "r1", name: "notes", description: "more", content: "changed" }] }));
    fireEvent.click(within(sec).getByRole("button", { name: "Edit notes" }));
    fireEvent.click(within(sec).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(sec).getByRole("button", { name: "Delete notes" }));
    const dlg = await screen.findByRole("alertdialog", { name: "Delete the resource notes?" });
    expect(dlg).toHaveTextContent("It is removed in a new version of the memory. The earlier version keeps it, so you can restore it from History.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(sec).getByRole("button", { name: "Delete notes" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete resource" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, { version: "v1", resources: [] }));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Resource deleted. notes is still in the earlier version in History.");
  });

  it("says there are no resources, and gives a project member none to change", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({ kind: "project", project: { id: 5, name: "shop" }, resources: [] })) }));
    expect(await screen.findByText(/No resources\. A resource holds what an agent needs only sometimes/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add a resource/ })).toBeNull();
  });

  it("links a memory with a search to pick and the kind of link, and removes a link", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    await screen.findByRole("heading", { name: "Linked memories" });
    fireEvent.click(await screen.findByRole("button", { name: "Remove the link to Other" }));
    await waitFor(() => expect(api.removeLink).toHaveBeenCalledWith(id, "22222222-2222-2222-2222-222222222222"));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Link removed. The link to Other is gone.");
    fireEvent.click(screen.getByRole("button", { name: /Link a memory/ }));
    expect(screen.getByRole("button", { name: "Add link" })).toBeDisabled();
    const box = screen.getByRole("combobox", { name: "Memory" });
    fireEvent.change(box, { target: { value: "shared" } });
    fireEvent.click(await screen.findByRole("option", { name: /Shared deploy/ }));
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: "supersedes" } });
    fireEvent.click(screen.getByRole("button", { name: "Add link" }));
    await waitFor(() => expect(api.addLink).toHaveBeenCalledWith(id, "33333333-3333-3333-3333-333333333333", "supersedes"));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Link added. Prefer tabs replaces Shared deploy.");
    fireEvent.click(screen.getByRole("button", { name: /Link a memory/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Add link" })).toBeNull();
  });

  it("says there are no links, and keeps a link that points at this memory from being removed here", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({}, { links: [{ id: "e2", kind: "supersedes", direction: "from", memoryId: "22222222-2222-2222-2222-222222222222", name: "Other", description: "" }] })) }));
    expect(await screen.findByText("It replaces this memory")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove the link/ })).toBeNull();
    cleanup();
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => detail({}, { links: [] })) }));
    expect(await screen.findByText("No links. Write [[title]] in the text to link one.")).toBeInTheDocument();
  });

  it("keeps a link that was refused where it was, and says why", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ removeLink: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such link", code: "not-found" }))) }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove the link to Other" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No such link");
    expect(screen.getByRole("link", { name: "Other" })).toBeInTheDocument();
  });

  it("changes the tags in place, with counts, and a tag chip lists the memories that have it", async () => {
    const api = fakeApi();
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    const sec = (await screen.findByRole("heading", { name: "Tags" })).closest("section")!;
    expect(sec).toHaveTextContent("How search finds this memory. Click a tag to list the memories that have it.");
    fireEvent.click(within(sec).getByRole("button", { name: /Show memories tagged style/ }));
    expect(window.location.hash).toBe("#/me/memories/project/3?tag=style");
    fireEvent.click(within(sec).getByRole("button", { name: /Tag: add or remove tags/ }));
    const box = within(sec).getByRole("combobox");
    fireEvent.change(box, { target: { value: "errors" } });
    fireEvent.keyDown(box, { key: "Enter" });
    fireEvent.click(within(sec).getByRole("button", { name: /Save tags/ }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, { version: "v1", tags: ["style", "errors"] }));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Tags changed. style, errors on Prefer tabs. That is a new version of the memory.");
  });

  it("opens History with what each version changed and who made it, View and Compare with current, and a version in an 820 px dialog with Text and Changes", async () => {
    const versions = [
      { id: "v3", t: NOW - DAY, authorKind: "person", authorName: "Ed", current: true },
      { id: "v2", t: NOW - 2 * DAY, authorKind: "agent", authorName: "worker", current: false, label: "Tags added errors" },
      { id: "v1", t: NOW - 3 * DAY, authorKind: "agent", authorName: "worker", current: false },
    ];
    const old = { id: "v2", t: NOW - 2 * DAY, authorName: "worker", name: "Prefer tabs", description: "Old description", body: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nold line", tags: ["style", "errors"], type: "user", resources: [] };
    const api = fakeApi({ get: vi.fn(async () => detail({ body: "Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6\nLine 7\nnew line" }, { versions })), version: vi.fn(async (_i: string, v: string) => ({ ok: true, version: { ...old, id: v } })) });
    show(`#/me/memories/memory/${id}`, api);
    const hist = (await screen.findByRole("heading", { name: "History" })).closest("section")!;
    const rows = within(hist).getAllByRole("listitem");
    expect(rows.map((r) => r.querySelector("b")?.textContent)).toEqual(["Current version", "Tags added errors", "First version"]);
    expect(rows[0]).toHaveTextContent("Current");
    expect(rows[0]).toHaveTextContent("Ed, ");
    expect(rows[1]).toHaveTextContent("Agent worker, ");
    expect(within(rows[0]!).queryByRole("button", { name: "Compare with current" })).toBeNull();
    fireEvent.click(within(rows[1]!).getByRole("button", { name: "View" }));
    let dlg = await screen.findByRole("dialog", { name: "Tags added errors" });
    expect(dlg.className).toContain("mm-wide");
    expect(await within(dlg).findByTestId("version-text")).toHaveTextContent("old line");
    expect(dlg).toHaveTextContent("Prefer tabs. Agent worker, ");
    fireEvent.click(within(dlg).getByRole("button", { name: "Changes" }));
    const diff = await within(dlg).findByTestId("version-diff");
    expect(diff).toHaveTextContent("5 lines that did not change");
    expect(diff).toHaveTextContent("old line");
    expect(diff).toHaveTextContent("new line");
    expect(diff).toHaveTextContent("Description: Old description");
    expect(diff).toHaveTextContent("Tags: style, errors");
    expect(diff).toHaveTextContent("Type: user");
    expect(dlg).toHaveTextContent("Red is in this version and not in current version. Green is the other way round.");
    const against = within(dlg).getByRole("combobox", { name: "Compared with" });
    fireEvent.click(against);
    expect(within(dlg).getAllByRole("option")).toHaveLength(2);
    fireEvent.click(within(dlg).getByRole("option", { name: /First version/ }));
    await waitFor(() => expect(api.version).toHaveBeenCalledWith(id, "v1"));
    expect(await within(dlg).findByText(/not in first version\./)).toBeInTheDocument();
    expect(dlg).toHaveTextContent(`${old.body.length} characters.`);
    fireEvent.click(within(dlg).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(rows[2]!).getByRole("button", { name: "Compare with current" }));
    dlg = await screen.findByRole("dialog", { name: "First version" });
    expect(await within(dlg).findByTestId("version-diff")).toBeInTheDocument();
  });

  it("restores a version after asking, as a new version, and says so", async () => {
    const versions = [
      { id: "v2", t: NOW - DAY, authorKind: "person", authorName: "Ed", current: true },
      { id: "v1", t: NOW - 3 * DAY, authorKind: "agent", authorName: "worker", current: false },
    ];
    const api = fakeApi({ get: vi.fn(async () => detail({}, { versions })) });
    show(`#/me/memories/memory/${id}`, api);
    render(<Notices />);
    const hist = (await screen.findByRole("heading", { name: "History" })).closest("section")!;
    fireEvent.click(within(within(hist).getAllByRole("listitem")[1]!).getByRole("button", { name: "View" }));
    const dlg = await screen.findByRole("dialog", { name: "First version" });
    fireEvent.click(await within(dlg).findByRole("button", { name: "Restore this version…" }));
    const ask = await screen.findByRole("alertdialog", { name: "Restore this version?" });
    expect(ask).toHaveTextContent("becomes a new version. Nothing is lost: the current text stays in History.");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.edit).not.toHaveBeenCalled();
    fireEvent.click(within(hist).getAllByRole("button", { name: "View" })[1]!);
    fireEvent.click(await screen.findByRole("button", { name: "Restore this version…" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Restore this version" }));
    await waitFor(() => expect(api.edit).toHaveBeenCalledWith(id, expect.objectContaining({ version: "v1", body: "old text" })));
    expect(await screen.findByTestId("notices")).toHaveTextContent("Version restored. It is the current version now.");
  });

  it("says a version that cannot be read, and pages the history past 25 versions", async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `v${i}`, t: NOW - i * DAY, authorKind: "agent", authorName: "worker", current: i === 0 }));
    const api = fakeApi({ get: vi.fn(async () => detail({}, { versions: many })), version: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such version", code: "not-found" }))) });
    show(`#/me/memories/memory/${id}`, api);
    const hist = (await screen.findByRole("heading", { name: "History" })).closest("section")!;
    expect(within(hist).getAllByRole("listitem")).toHaveLength(25);
    expect(within(hist).getByText(/Showing 1 to 25 of 30/)).toBeInTheDocument();
    fireEvent.click(within(hist).getAllByRole("button", { name: "View" })[1]!);
    expect(await screen.findByRole("alert")).toHaveTextContent("No such version");
  });

  it("opens the memory's log as When, What, Who with the memory named, folds the Opened lines of one day and never shows any text", async () => {
    const entries = [
      ...[5, 4, 3].map((n) => ({ id: n, t: NOW + n * 1000, act: "open", memoryId: id, personId: 4, agentName: null })),
      { id: 2, t: NOW - DAY, act: "unflag", memoryId: id, personId: 4, agentName: null },
      { id: 1, t: NOW - 2 * DAY, act: "create", memoryId: null, personId: null, agentName: "worker" },
    ];
    const api = fakeApi({ log: vi.fn(async () => ({ ok: true, total: 5, page: 1, pageSize: 25, entries })) });
    show(`#/me/memories/memory/${id}`, api);
    const log = await screen.findByTestId("memory-log");
    expect(within(log).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["When", "What", "Who"]);
    expect(within(log).getAllByRole("row")).toHaveLength(4);
    expect(within(log).getByText("Opened Prefer tabs 3 times today")).toBeInTheDocument();
    expect(within(log).getByText("Cleared the flag on Prefer tabs")).toBeInTheDocument();
    expect(within(log).getByText("Created Prefer tabs")).toBeInTheDocument();
    expect(within(log).getByText("worker, an agent")).toBeInTheDocument();
    expect(within(log).getAllByText("You, in the console")).toHaveLength(2);
  });

  it("says an Opened run on another day, a single Opened line as it is, and pages a long log", async () => {
    const entries = [
      { id: 3, t: NOW - 3 * DAY, act: "open", memoryId: id, personId: 4, agentName: null },
      { id: 2, t: NOW - 3 * DAY + 1000, act: "open", memoryId: id, personId: 4, agentName: null },
      { id: 1, t: NOW - 5 * DAY, act: "open", memoryId: id, personId: 4, agentName: null },
    ];
    const api = fakeApi({ log: vi.fn(async () => ({ ok: true, total: 60, page: 1, pageSize: 25, entries })) });
    show(`#/me/memories/memory/${id}`, api);
    const log = await screen.findByTestId("memory-log");
    expect(within(log).getByText(/^Opened Prefer tabs 2 times on /)).toBeInTheDocument();
    expect(within(log).getByText("Opened Prefer tabs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(api.log).toHaveBeenCalledWith(id, 2, 25));
  });

  it("says what a pin did in the memory's log, in the words the project's record uses (#1515)", async () => {
    const entries = ["pin", "unpin", "pin-release", "pin-assign"].map((act, i) => ({ id: i + 1, t: NOW - i, act, memoryId: id, personId: 4, agentName: null }));
    show(`#/me/memories/memory/${id}`, fakeApi({ log: vi.fn(async () => ({ ok: true, total: 4, page: 1, pageSize: 25, entries })) }));
    const log = await screen.findByTestId("memory-log");
    for (const w of ["Pinned in chat", "Pin removed", "Pin released because the chat was removed", "Pin assigned to another person"]) expect(within(log).getByText(`${w}: Prefer tabs`)).toBeInTheDocument();
  });

  it("says the log of a project memory is for its maintainers, in the server's words for any other refusal", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ log: vi.fn(async () => Promise.reject(new RespondError(403, { error: "x", code: "not-a-maintainer" }))) }));
    expect(await screen.findByText("The log of a project memory is for the project's maintainers.")).toBeInTheDocument();
    cleanup();
    show(`#/me/memories/memory/${id}`, fakeApi({ log: vi.fn(async () => Promise.reject(new RespondError(500, { error: "The log broke", code: "x" }))) }));
    expect(await screen.findByText("The log broke")).toBeInTheDocument();
  });

  it("says a memory that is not there, or not the person's, is not found", async () => {
    show(`#/me/memories/memory/${id}`, fakeApi({ get: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" }))) }));
    expect(await screen.findByRole("alert")).toHaveTextContent("not there any more, or it is not yours");
  });
});

describe("Recently deleted and My log", () => {
  const trashed = (over: Partial<MemoryListRow> & Partial<MemoryDetail["memory"]> = {}) => ({ state: "trashed", trashedAt: NOW - DAY, trashedByName: "Ed", trashedByKind: "you", endsAt: NOW + 29 * DAY, ...over }) as const;
  const trashApi = (rows: MemoryListRow[], total = rows.length) => fakeApi({ trash: vi.fn(async () => ({ ok: true, total, page: 1, pageSize: 50, sort: "trashed", rows })) });

  it("lists what is in the trash as the board draws it: who, why, the day it is gone, Open and Restore, and restores one with a notice", async () => {
    const api = fakeApi();
    show("#/me/memories/trash", api);
    render(<Notices />);
    expect(await screen.findByText(/Deleted memories stay here, with all their text, for 30 days\./)).toBeInTheDocument();
    const table = await screen.findByTestId("trash-list");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Memory", "Deleted by", "Why", "Gone for good", "Actions"]);
    expect(within(table).getByText("in 29 days")).toBeInTheDocument();
    expect(within(table).getByRole("link", { name: "Open Prefer tabs" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
    expect(within(table).getByText("Puts it back in podium as it was.")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Restore Prefer tabs" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalled());
    const notice = await screen.findByTestId("notices");
    await waitFor(() => expect(notice).toHaveTextContent("Prefer tabs is back in podium."));
    expect(within(notice).getByRole("link", { name: "Open it" })).toHaveAttribute("href", "#/me/memories/memory/11111111-1111-1111-1111-111111111111");
  });
  it("says who deleted each memory and why, for each kind of deleter, and what a restore does after an Admin's delete", async () => {
    const rows = [
      row(trashed({ id: "a", name: "by-agent", trashedByKind: "agent", trashedByName: "main", trashReason: "No longer true." })),
      row(trashed({ id: "b", name: "by-admin", trashedByKind: "admin", trashedByName: "Dana", trashReason: "Held a password hint." })),
      row(trashed({ id: "c", name: "by-review", trashedByKind: "review", trashedByName: "main", trashReason: "Says the same as another." })),
      row(trashed({ id: "d", name: "by-me", trashedByKind: "you" })),
      row(trashed({ id: "e", name: "by-agent-silent", trashedByKind: "agent", trashedByName: "main" })),
      row(trashed({ id: "f", name: "by-other", trashedByKind: "person", trashedByName: null })),
    ];
    const api = trashApi(rows);
    show("#/me/memories/trash", api);
    render(<Notices />);
    const table = await screen.findByTestId("trash-list");
    for (const t of ["Your agent main", "An Admin, Dana", "You, approving a review proposal", "You", "Someone", "No longer true.", "Held a password hint.", "Says the same as another.", "Deleted in the console.", "Your agent gave no reason."]) expect(within(table).getAllByText(t).length).toBeGreaterThan(0);
    expect(within(table).getByText("Puts it back in podium as it was. It comes back personal, because an Admin deleted it.")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Restore by-admin" }));
    await waitFor(() => expect(screen.getByTestId("notices")).toHaveTextContent("by-admin is back in podium, personal, because an Admin deleted it."));
  });
  it("shows the pager only past 25 rows", async () => {
    show("#/me/memories/trash", trashApi([row(trashed())], 25));
    await screen.findByTestId("trash-list");
    expect(screen.queryByText(/Rows per page/)).toBeNull();
    cleanup();
    show("#/me/memories/trash", trashApi([row(trashed())], 26));
    expect(await screen.findByText(/Rows per page/)).toBeInTheDocument();
  });
  it("shows the reason an Admin gave on a deleted memory, in the list and on its page", async () => {
    const gave = trashed({ trashedByName: "Dana", trashedByKind: "admin", trashReason: "held a supplier's price" });
    const api = fakeApi({ trash: vi.fn(async () => ({ ok: true, total: 1, page: 1, pageSize: 50, sort: "trashed", rows: [row(gave)] })), get: vi.fn(async () => detail(gave)) });
    show("#/me/memories/trash", api);
    expect(await screen.findByText("held a supplier's price")).toBeInTheDocument();
    cleanup();
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", api);
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(bar).toHaveTextContent("An Admin, Dana deleted it on");
    expect(bar).toHaveTextContent("Why: held a supplier's price");
    expect(bar).toHaveTextContent("Until then agents do not get it and search does not find it. After that its text and every version are purged.");
    expect(within(bar).getByRole("link", { name: "Back to Recently deleted" })).toHaveAttribute("href", "#/me/memories/trash");
    expect(screen.getByRole("link", { name: /All recently deleted/ })).toBeInTheDocument();
    expect(screen.queryByText("A deleted memory is not voted on.")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Votes" })).toBeNull();
  });
  it("offers Compare the two for a deleted duplicate, red for what is only in the deleted one and green for what stays", async () => {
    const dup = detail({ ...trashed(), body: "same\nonly deleted", duplicateOf: { id: "22222222-2222-2222-2222-222222222222", name: "Other" } });
    const get = vi.fn(async (id: string) => (id === "22222222-2222-2222-2222-222222222222" ? detail({ id, name: "Other", body: "same\nonly kept" }) : dup));
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get }));
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(bar).toHaveTextContent("It duplicates Other.");
    fireEvent.click(within(bar).getByRole("button", { name: "Compare the two" }));
    const diff = await screen.findByRole("group", { name: "The deleted memory against the one that stays" });
    expect(diff).toHaveTextContent("only deleted");
    expect(diff).toHaveTextContent("only kept");
    expect(screen.getByText(/Red is only in the deleted memory\. Green is only in Other, which stays\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close (Esc)" }));
    expect(screen.queryByRole("group", { name: "The deleted memory against the one that stays" })).toBeNull();
  });
  it("says why Compare the two failed, and offers none for a memory nothing replaces", async () => {
    const dup = detail({ ...trashed(), duplicateOf: { id: "22222222-2222-2222-2222-222222222222", name: "Other" } });
    const get = vi.fn(async (id: string) => (id === "22222222-2222-2222-2222-222222222222" ? Promise.reject(new RespondError(404, { error: "No such memory", code: "not-found" })) : dup));
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get }));
    fireEvent.click(await screen.findByRole("button", { name: "Compare the two" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No such memory");
    cleanup();
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", fakeApi({ get: vi.fn(async () => detail(trashed())) }));
    await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(screen.queryByRole("button", { name: "Compare the two" })).toBeNull();
  });
  it("restores from a deleted memory's page with the tip and a notice with no Open it, and says nothing is deleted when it is empty", async () => {
    const api = fakeApi({ get: vi.fn(async () => detail(trashed({ trashedByKind: "admin", trashedByName: "Dana" }))) });
    show("#/me/memories/memory/11111111-1111-1111-1111-111111111111", api);
    render(<Notices />);
    const bar = await screen.findByRole("region", { name: /Deleted\. Gone for good/ });
    expect(within(bar).getByText("Puts it back in podium as it was, with its history. It comes back personal, because an Admin deleted it.")).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(api.restore).toHaveBeenCalled());
    const notice = await screen.findByTestId("notices");
    await waitFor(() => expect(notice).toHaveTextContent("Prefer tabs is back in podium, personal, because an Admin deleted it."));
    expect(within(notice).queryByRole("link", { name: "Open it" })).toBeNull();
    cleanup();
    show("#/me/memories/trash", trashApi([], 0));
    expect(await screen.findByText("Nothing was deleted")).toBeInTheDocument();
    expect(screen.getByText("When you, your agent, a review or an Admin deletes a memory, it waits here for 30 days.")).toBeInTheDocument();
    cleanup();
    show("#/me/memories/trash", fakeApi({ trash: vi.fn(async () => Promise.reject(new RespondError(500, { error: "broken", code: "x" }))) }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });
  it("lists the person's own log", async () => {
    show("#/me/memories/log");
    const log = await screen.findByTestId("my-log");
    expect(within(log).getByText("You, in the console")).toBeInTheDocument();
    expect(within(log).getByText("worker, an agent")).toBeInTheDocument();
  });
});

describe("live updates", () => {
  it("asks again when the brain counter moves, at most once a second, and on no timer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { api, rerender } = show("#/me/memories/project/3");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      const first = (api.listAll as ReturnType<typeof vi.fn>).mock.calls.length;
      expect(first).toBeGreaterThan(0);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600_000);
      });
      expect((api.listAll as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first);
      // The first signal after a quiet while is answered at once; the ones that follow inside the second are one more read when it ends.
      rerender(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10);
      });
      expect((api.listAll as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 1);
      rerender(2);
      rerender(3);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect((api.listAll as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect((api.listAll as ReturnType<typeof vi.fn>).mock.calls.length).toBe(first + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});
