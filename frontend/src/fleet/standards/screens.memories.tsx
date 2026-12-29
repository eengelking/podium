// Screens the memories standards samples are cut from (#1356). See screens.tsx. Each one is My memories itself at one of its
// addresses, against fake routes with the data the page tests use; `act` clicks its way to a state.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi, type MockInstance } from "vitest";
import { resetNoticeBoard } from "../components/noticeStore";
import { MyMemoriesPage } from "../MyMemories";
import { clearMarks, holdMarks } from "../searchMarks";
import { RespondError, type BrainReporter, type BrainSwitchesApi, type ImportItem, type ImportUpload, type MemoriesApi, type MemoryDetail, type MemoryListRow, type MemoryOverview, type OffersApi, type RequestsApi, type ReviewApi, type ReviewProposal, type SyncApi, type SyncFolder } from "../respondApi";
import type { RespondMe } from "../types";
import type { Screen } from "./screens";

const NOW = Date.UTC(2026, 9, 12, 14, 30);
const DAY = 86_400_000;
const ME: RespondMe = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };

const ID = "11111111-1111-1111-1111-111111111111";
const ID2 = "22222222-2222-2222-2222-222222222222";
const ID3 = "33333333-3333-3333-3333-333333333333";
const ID4 = "44444444-4444-4444-4444-444444444444";
const P1 = "aaaaaaaa-1111-1111-1111-111111111111";
const P2 = "bbbbbbbb-2222-2222-2222-222222222222";
const P3 = "cccccccc-3333-3333-3333-333333333333";

// ---- the overview ---------------------------------------------------------------------------------------------------

const OVERVIEW: MemoryOverview = { ok: true, projects: [{ id: 3, name: "podium", maintainer: true, personal: 4, shared: 2 }, { id: 5, name: "shop", maintainer: false, personal: 0, shared: 0 }], global: 2, trash: 2, tags: 4 };
const VISIT = NOW - 3 * DAY;
const DASH: MemoryOverview = {
  ...OVERVIEW,
  lastVisit: VISIT,
  needs: { requests: 2, offers: 1, conflicts: 1, imports: 1, paused: 0, review: 3, total: 8 },
  since: {
    changed: 2,
    uses: 9,
    votes: { up: 4, down: 1 },
    rows: [
      { id: ID, name: "prefer-tabs", kind: "personal", projectId: 3, version: "v2", changedAt: NOW - DAY, by: "worker", byKind: "agent", byYou: false },
      { id: ID3, name: "deploy-steps", kind: "project", projectId: null, version: "v1", changedAt: NOW - 2 * DAY, by: "Ed", byKind: "person", byYou: true },
    ],
  },
  usage: Array.from({ length: 30 }, (_, i) => ({ day: NOW - (29 - i) * DAY, use: i % 7, notRelevant: 0 })),
  health: {
    projects: [
      { id: 3, name: "podium", memories: 6, stale: 2, down: 1, never: 1, flagged: 1 },
      { id: 5, name: "shop", memories: 0, stale: 0, down: 0, never: 0, flagged: 0 },
    ],
    global: { id: null, name: "Global", memories: 2, stale: 1, down: 0, never: 1, flagged: 0 },
    total: { memories: 8, stale: 3, down: 1, never: 2, flagged: 1 },
    truncated: true,
  },
};

// ---- a list and a memory --------------------------------------------------------------------------------------------

const row = (over: Partial<MemoryListRow> = {}): MemoryListRow => ({
  id: ID, kind: "personal", projectId: 3, type: "feedback", state: "active", name: "prefer-tabs", description: "When editing a source file", tags: ["style", "lint"], pinned: false, updatedAt: NOW - 2 * DAY, lastUsed: NOW - 3 * 3_600_000, checkedAt: null, weight: 6.5, writtenByName: "worker", mine: true, version: "v1", ...over,
});
const ROWS: MemoryListRow[] = [
  row({ pinned: true, checkedAt: NOW - DAY, adminReading: true }),
  row({ id: ID2, name: "test-before-push", description: "Run the tests before a push", type: "project", weight: 4.2, tags: [] }),
  row({ id: ID3, kind: "project", name: "deploy-steps", description: "How a release reaches production", type: "reference", state: "flagged", flaggers: 2, mine: false, writtenByName: "Maya", tags: ["release"], weight: 3.1 }),
  row({ id: ID4, name: "review-small-prs", description: "Keep a pull request small", changeWaiting: true, weight: 1.4, lastUsed: null, tags: ["workflow"] }),
  row({ id: "55555555-5555-5555-5555-555555555555", name: "api-port", description: "The API listens on 4317", weight: 0.6, mine: false, writtenByName: "Sam", tags: [] }),
];

const BODY = [
  "# Indentation",
  "Use **tabs** in Go and `gofmt` before a commit. See [[test-before-push]].",
  "- Keep one level of nesting",
  "  - a second level is drawn smaller",
  "1. Format",
  "2. Test",
].join("\n");
const detail = (over: Partial<MemoryDetail["memory"]> = {}, rest: Partial<MemoryDetail> = {}): MemoryDetail => ({
  ok: true,
  memory: {
    id: ID, kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "prefer-tabs", description: "When editing a source file", body: BODY, tags: ["style", "lint"], pinned: false,
    version: "v2", createdAt: NOW - 5 * DAY, updatedAt: NOW - 2 * DAY, lastUsed: NOW - DAY, checkedAt: null, checkedByName: null, writtenByName: "worker",
    resources: [{ id: "r1", name: "checklist", description: "Before a commit", content: "- format\n- test" }], references: [{ kind: "path", value: "server/src/x.ts" }], weight: 6.5, ...over,
  },
  links: [
    { id: "e1", kind: "related", direction: "to", memoryId: ID2, name: "test-before-push", description: "Run the tests before a push" },
    { id: "e2", kind: "supersedes", direction: "from", memoryId: ID4, name: "review-small-prs", description: "Keep a pull request small" },
  ],
  versions: [
    { id: "v2", t: NOW - 2 * DAY, authorKind: "person", authorName: "Ed", current: true },
    { id: "v1", t: NOW - 5 * DAY, authorKind: "agent", authorName: "worker", current: false },
  ],
  votes: { mine: null, up: 2, down: 0, count: 2, uses: 4 },
  adminReading: [],
  flags: 0,
  flagsToHide: 3,
  ...rest,
});

const PROJECT_STATE = {
  ok: true as const,
  project: { id: 3, name: "podium" },
  you: { member: true, maintainer: true, actsAsMaintainer: true, admin: false, canAsk: false, canSendRequests: true, canDecide: true },
  maintainers: { count: 1, names: ["Ed"] },
  noMaintainer: false,
  requests: { pending: 2 },
  held: 0,
  ask: { state: "none" },
  limits: { flagsToHide: 3 },
};

interface Over {
  overview?: MemoryOverview;
  rows?: MemoryListRow[];
  memory?: MemoryDetail;
  api?: Record<string, unknown>;
  requests?: Record<string, unknown>;
  sync?: Record<string, unknown>;
  review?: Record<string, unknown>;
  offers?: Record<string, unknown>;
  brain?: Record<string, unknown>;
  brainOn?: boolean;
  machinesOn?: boolean;
}

const ok = <T,>(v: T) => async () => v;
const never = () => new Promise<never>(() => {});
const refuse = (message: string, code = "refused") => async () => Promise.reject(new RespondError(409, { ok: false, error: message, code }));

function memoriesFake(o: Over): MemoriesApi {
  const rows = o.rows ?? ROWS;
  return {
    overview: ok(o.overview ?? DASH),
    listAll: ok({ ok: true, total: rows.length, truncated: false, rows }),
    search: ok({ ok: true, more: true, cursor: "c2", rows: [row({ snippet: "Use tabs in Go and gofmt before a commit." }), row({ id: ID2, name: "test-before-push" })] }),
    trash: ok({
      ok: true, total: 2, page: 1, pageSize: 50, sort: "trashed",
      rows: [
        row({ state: "trashed", trashedAt: NOW - DAY, trashedByKind: "agent", trashedByName: "worker", trashReason: "It duplicates a newer memory.", endsAt: NOW + 29 * DAY }),
        row({ id: ID3, projectId: null, name: "old-port", description: "The port before 1.8", state: "trashed", trashedAt: NOW - 20 * DAY, trashedByKind: "you", trashedByName: "Ed", endsAt: NOW + 10 * DAY }),
      ],
    }),
    log: ok({ ok: true, total: 3, page: 1, pageSize: 25, entries: [
      { id: 3, t: NOW - 3_600_000, act: "open", memoryId: ID, personId: null, agentName: "worker", memoryName: "prefer-tabs", memoryOpenable: true },
      { id: 2, t: NOW - DAY, act: "change", memoryId: ID, personId: 4, agentName: null, memoryName: "prefer-tabs", memoryOpenable: true },
      { id: 1, t: NOW - 5 * DAY, act: "create", memoryId: null, personId: null, agentName: "worker", memoryName: "old-port" },
    ] }),
    get: ok(o.memory ?? detail()),
    version: async (_m: string, id: string) => ({ ok: true, version: { id, t: NOW - 5 * DAY, authorName: "worker", name: "prefer-tabs", description: "When editing a source file", tags: ["style"], body: id === "v2" ? BODY : BODY.replace("**tabs** in Go", "**spaces** everywhere") } }),
    tags: ok({ ok: true, tags: [
      { tag: "lint", yours: 2, others: 1, projects: [{ id: 3, name: "podium" }, { id: null, name: "Global" }] },
      { tag: "style", yours: 2, others: 0, projects: [{ id: 3, name: "podium" }] },
      { tag: "release", yours: 0, others: 1, projects: [{ id: 3, name: "podium" }] },
    ] }),
    ...o.api,
  } as unknown as MemoriesApi;
}

// ---- sync, review, offers and machines ------------------------------------------------------------------------------

const item = (pos: number, over: Partial<ImportItem> = {}): ImportItem => ({
  pos, name: "prefer-tabs.md", memoryId: null, scan: null, approved: false, type: "feedback", title: "prefer-tabs", description: "When editing a source file", body: "Use **tabs**.", tags: ["style"], write: false, origin: null, ...over,
});
const UPLOAD: ImportUpload = {
  id: "imp-standards-1", kind: "import", reporterKey: "key-dev-laptop", machine: "dev-laptop", memoryMode: false, harness: "claude-code", folderId: "f1", createdAt: NOW - DAY, endsAt: NOW + 6 * DAY,
  items: [
    item(0),
    item(1, { name: "api-port.md", title: "api-port", description: "The API listens on 4317", tags: [] }),
    item(2, { name: "tokens.md", title: "tokens", description: "", scan: "GitHub token", body: "", tags: [] }),
    item(3, { name: "deploy-steps.md", title: "deploy-steps", description: "How a release reaches production", write: true, memoryId: ID3, origin: { by: "agent", name: "worker", at: NOW - 4 * DAY } }),
  ],
};
const folder = (folderId: string, machine: string, over: Partial<SyncFolder> = {}): SyncFolder => ({
  reporterKey: `key-${machine}`, machine, harness: "claude-code", folderId, label: `The ${folderId} folder`, files: 3, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: NOW - 600_000,
  index: { all: { files: 12, bytes: 4200 }, pinned: { files: 2, bytes: 700 } }, relinkTo: [], ...over,
});
const FOLDERS = [
  folder("f1", "dev-laptop", { label: "The podium folder", state: "first" }),
  folder("paused", "build-box", { state: "paused", lastSynced: NOW - 3 * 3_600_000 }),
  folder("notes", "build-box", { includeGlobal: true, pinnedOnly: true, lastSynced: null }),
  folder("moved", "dev-laptop", { label: "A folder that moved", state: "moved", projectId: null, projectName: null, lastSynced: null, relinkTo: [{ folderId: "old", label: "The podium-old folder", files: 14 }] }),
];
const PROJECTS = [{ id: 3, name: "podium" }, { id: 5, name: "shop" }];

const proposal = (over: Partial<ReviewProposal> = {}): ReviewProposal => ({
  id: P1, runId: "run-1", projectId: 3, memoryId: ID, name: "prefer-tabs", kind: "personal", starter: { id: 4, name: "Ed" }, change: "edit", reason: "The repository moved from spaces to tabs.", note: null, state: "open", stale: false,
  targetMemory: null, createdAt: NOW - 3_600_000, decidedAt: null, decisionReason: null, requestId: null, agent: { id: "a1", name: "reviewer" }, ...over,
});
const PROPOSALS = [
  proposal({ note: "The older text is kept in History." }),
  proposal({ id: P2, change: "delete", name: "old-port", reason: "The port changed in 1.8." }),
  proposal({ id: P3, change: "merge", name: "review-small-prs", stale: true, targetMemory: ID2 }),
  proposal({ id: "dddddddd-4444-4444-4444-444444444444", change: "flag", kind: "project", name: "deploy-steps" }),
];
const run = { id: "run-1", projectId: 3, project: "podium", sessionId: "s1", session: "dev-laptop", live: true, startedAt: NOW - 60_000, expiresAt: NOW + 100 * 60_000, endedAt: null, endedHow: null, open: true, agent: null, reads: 12, proposals: 4, limits: { memories: 500, proposals: 200, minutes: 120 } };

const rep = (machine: string, over: Partial<BrainReporter> = {}): BrainReporter => ({
  key: `key-${machine}`, machine, os: "macOS", version: "1.8.0", option: "memory", mode: "sync", on: true, access: "readwrite", syncDirection: "both", importAsked: false, effective: "sync", canWrite: true, outbox: 0, status: null, state: "reporting", lastSeenAt: NOW, ...over,
});
const MACHINES = [rep("dev-laptop"), rep("build-box"), rep("build-pi", { option: "sync", access: "read", syncDirection: "off" })];

const listOf = (rows: ReviewProposal[]) => ({ ok: true as const, total: rows.length, page: 1, pageSize: 25, rows, counts: { open: rows.length, decided: 1 } });

function syncFake(o: Over): SyncApi {
  return {
    imports: ok({ ok: true, uploads: [UPLOAD] }),
    tags: ok({ ok: true, tags: [{ tag: "style", count: 2 }, { tag: "lint", count: 1 }] }),
    setFolder: ok({ ok: true }),
    waiting: ok({ ok: true, uploads: [] }),
    conflicts: ok({ ok: true, conflicts: [] }),
    merges: ok({ ok: true, merges: [] }),
    folders: ok({ ok: true, folders: FOLDERS, projects: PROJECTS }),
    ...o.sync,
  } as unknown as SyncApi;
}

function reviewFake(o: Over): ReviewApi {
  return {
    settings: ok({ ok: true, reviewer: true, brainOn: true }),
    runs: ok({ ok: true, runs: [run] }),
    proposals: async (state: string) => (state === "decided" ? listOf([proposal({ state: "approved", decidedAt: NOW - DAY })]) : listOf(PROPOSALS)),
    proposal: async (id: string) => {
      const p = PROPOSALS.find((x) => x.id === id) ?? PROPOSALS[0]!;
      return {
        ok: true, proposal: p,
        proposed: p.change === "edit" ? { type: "feedback", name: "prefer-tabs", description: "When editing", body: "Use tabs.\nRun gofmt.", tags: [], resources: [] } : null,
        current: { version: "v1", content: { type: "feedback", name: "prefer-tabs", description: "When editing", body: "Use spaces.\nRun gofmt.", tags: [] } },
        target: p.change === "merge" ? { id: ID2, name: "test-before-push" } : null,
      };
    },
    preview: ok({
      ok: true, project: { id: 3, name: "podium" }, reviewer: true, brainOn: true, run: null,
      sessions: [{ id: "s1", name: "dev-laptop", eligible: true, why: null }, { id: "s2", name: "tablet", eligible: false, why: "This session is set to Read in My reporters: a review run needs Read and write." }],
      estimate: { project: 4, own: 3, total: 7, reads: 7, tokens: 12_000 }, limits: { memories: 500, proposals: 200, minutes: 120 },
    }),
    ...o.review,
  } as unknown as ReviewApi;
}

// ---- the screens ----------------------------------------------------------------------------------------------------

/** Lets the fake routes answer and React draw them. */
const settle = () => act(async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); });
let clock: MockInstance<() => number> | undefined;

type Step = (body: HTMLElement) => void | Promise<void>;
const click = (name: string | RegExp, within_?: () => HTMLElement): Step => async () => {
  const from = within_ ? within(within_()) : screen;
  fireEvent.click(from.getAllByRole("button", { name })[0]!);
  await settle();
};
const type = (label: string | RegExp, value: string): Step => async () => {
  fireEvent.change(screen.getByLabelText(label, { selector: "input, textarea" }), { target: { value } });
  await settle();
};
const dialog = () => screen.getByRole("dialog");
const alertDialog = () => screen.getByRole("alertdialog");
/** An item of the first row's Actions menu. */
const rowAction = (memory: string, name: string): Step => async (body) => {
  const menu = body.querySelector<HTMLElement>(`summary[aria-label="Actions for ${memory}"]`)!;
  fireEvent.click(menu);
  fireEvent.click(within(menu.closest("details")!).getByRole("menuitem", { name, hidden: true }));
  await settle();
};
const openMenu: Step = async (body) => {
  fireEvent.click(body.querySelector<HTMLElement>(`summary[aria-label="Actions for prefer-tabs"]`)!);
  await settle();
};
const selectAll: Step = async () => {
  fireEvent.click(screen.getByRole("checkbox", { name: /^Select all/ }));
  await settle();
};

function page(hash: string, o: Over = {}, ...steps: Step[]): Screen {
  return {
    make: () => {
      resetNoticeBoard();
      clearMarks();
      // Each read of a page's own route waits a second after the last one. The clock moves on so that none has to.
      let t = NOW;
      clock = vi.spyOn(Date, "now").mockImplementation(() => (t += 5_000));
      window.location.hash = hash;
      const overview = o.overview ?? DASH;
      return (
        <MyMemoriesPage
          me={ME}
          brainOn={o.brainOn ?? true}
          api={memoriesFake({ ...o, overview })}
          requests={{ project: ok(PROJECT_STATE), ...o.requests } as unknown as RequestsApi}
          sync={syncFake(o)}
          review={reviewFake(o)}
          offers={{ inbox: ok({ ok: true, total: 1, rows: [] }), members: ok({ ok: true, members: [{ id: 7, name: "Maya" }, { id: 8, name: "Sam" }] }), ...o.offers } as unknown as OffersApi}
          brainAccess={{ access: ok({ on: true, indexing: false, serverTime: NOW, reporters: o.machinesOn === false ? MACHINES.map((m) => ({ ...m, on: false })) : MACHINES, projects: [], agents: [], others: [] }), ...o.brain } as unknown as BrainSwitchesApi}
          sessions={[{ harness: "claude-code", machine: { id: "key-dev-laptop" } } as never]}
          access={{ record: ok({ ok: true, serverTime: NOW, project: "podium", total: 0, page: 1, pageSize: 25, rows: [], asks: { total: 0, page: 1, pageSize: 25, rows: [] } }) } as never}
          rev={0}
          accessRev={0}
          now={NOW}
        />
      );
    },
    act: async (body) => {
      await settle();
      for (const step of steps) await step(body);
      await settle();
    },
    cleanup: () => {
      clock?.mockRestore();
      resetNoticeBoard();
      clearMarks();
      window.location.hash = "";
    },
  };
}

/** A screen opened from a search, whose words the memory's page marks. */
const marked = (s: Screen): Screen => ({ ...s, make: () => { const el = s.make(); holdMarks(ID, ["tabs"]); return el; } });
const TABLE = [
  "## Shortcuts",
  "| Shortcut | Expands to |",
  "| --- | --- |",
  "| `wni` | What is the next issue? |",
  "| `prm` | The PR has been merged. |",
].join("\n");
const LONG = Array.from({ length: 16 }, (_, i) => `Line ${i + 1}`).join("\n");

const LIST = "#/me/memories/project/3";
const MEMORY = `#/me/memories/memory/${ID}`;

const projectMemory = (over: Partial<MemoryDetail["memory"]> = {}, rest: Partial<MemoryDetail> = {}) => detail({ kind: "project", writtenByName: "Maya", ...over }, rest);
const flagged = [{ personId: 7, person: "Maya", at: NOW - DAY, reason: "outdated" }, { personId: 8, person: "Sam", at: NOW - 3_600_000, reason: null }];
const pinned = { source: { thread: "public", at: NOW - 2 * DAY, removedAt: null }, sourceWhere: "General", heldByPin: true, pinnedBy: { id: 4, name: "Ed", at: NOW - 2 * DAY } };
const trashed = detail({ state: "trashed", trashedAt: NOW - DAY, trashedByKind: "agent", trashedByName: "worker", trashReason: "It duplicates a newer memory.", endsAt: NOW + 29 * DAY, duplicateOf: { id: ID2, name: "test-before-push" } } as Partial<MemoryDetail["memory"]>);

export const MEMORIES_SCREENS: Record<string, Screen> = {
  "mm-overview": page("#/me/memories"),
  "mm-overview-intro": page("#/me/memories", { machinesOn: false, overview: { ...OVERVIEW, projects: [{ id: 3, name: "podium", maintainer: true, personal: 0, shared: 0 }], global: 0, trash: 0 }, sync: { waiting: ok({ ok: true, uploads: [] }) }, review: { proposals: ok(listOf([])) }, offers: { inbox: ok({ ok: true, total: 0, rows: [] }) } }),
  "mm-overview-changes": page("#/me/memories", {}, click("What changed in prefer-tabs"), async () => undefined),
  "mm-overview-version": page("#/me/memories", { api: { get: ok(detail()) } }, click("What changed in prefer-tabs"), click("Text", dialog)),
  "mm-reindexing": page("#/me/memories", { overview: { ...DASH, indexing: true } }),

  "mm-list": page(LIST, { sync: { conflicts: ok({ ok: true, conflicts: [{ id: P1, memoryId: ID2, name: "test-before-push", machine: "dev-laptop", harness: "claude-code", folderId: "f1", createdAt: NOW - DAY }] }) } }),
  "mm-list-global": page("#/me/memories/global", { rows: [row({ projectId: null, type: "user", name: "reply-in-short", description: "How to answer", tags: [] })] }),
  "mm-list-search": page(LIST, {}, type("Search", "#style gofmt tabs")),
  "mm-list-selected": page(LIST, {}, selectAll),
  "mm-list-menu": page(LIST, {}, openMenu),
  "mm-list-empty": page(LIST, { rows: [] }),
  "mm-list-nomatch": page(LIST, {}, async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "Type" }), { target: { value: "user" } });
    await settle();
  }),
  "mm-list-tag-pick": page(LIST, {}, async () => {
    fireEvent.click(screen.getByRole("combobox", { name: "Tag" }));
    await settle();
  }),
  "mm-tag-editor": page(LIST, {}, click("Tag: add or remove tags for prefer-tabs"), async () => {
    const field = screen.getByRole("combobox", { name: "Tags for prefer-tabs" });
    fireEvent.focus(field);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    await settle();
  }),
  "mm-tag-editor-error": page(LIST, {}, click("Tag: add or remove tags for prefer-tabs"), async () => {
    const field = screen.getByRole("combobox", { name: "Tags for prefer-tabs" });
    fireEvent.change(field, { target: { value: "Bad_Tag!" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await settle();
  }),
  "mm-dlg-rename": page(LIST, { api: { renameProject: refuse("A project name uses letters, digits and hyphens.") } }, click("Rename project"), click("Rename", dialog)),
  "mm-dlg-bulk-tag": page(LIST, {}, selectAll, click("Add tags…"), click(/^Add to/, dialog)),
  "mm-dlg-bulk-untag": page(LIST, {}, selectAll, click("Remove tags…")),
  "mm-dlg-share": page(LIST, {}, selectAll, click("Share…")),
  "mm-dlg-share-member": page(LIST, {}, selectAll, click("Share…"), async () => {
    fireEvent.click(within(dialog()).getByRole("radio", { name: /^One member/ }));
    await settle();
  }),
  "mm-dlg-delete": page(LIST, {}, selectAll, click("Delete…")),
  "mm-dlg-down": page(LIST, {}, rowAction("prefer-tabs", "Vote down…")),

  "mm-page": page(MEMORY, { memory: detail({ ...pinned }, { flaggedBy: flagged, flags: 2 }) }, click("Open")),
  "mm-page-marks": marked(page(MEMORY)),
  "mm-page-table": marked(page(MEMORY, { memory: detail({ body: TABLE }) })),
  "mm-page-global": page(MEMORY, { memory: detail({ project: null, type: "user" }) }),
  "mm-page-counts": page(MEMORY, {}, click("Edit"), type("Title", "a".repeat(112)), type("Description", "b".repeat(310))),
  "mm-page-fold": page(MEMORY, { memory: detail({ body: LONG }), api: { version: ok({ ok: true, version: { id: "v1", t: NOW - 5 * DAY, authorName: "worker", name: "prefer-tabs", description: "When editing a source file", tags: ["style", "lint"], body: LONG.replace("Line 8", "Line eight") } }) } }, click("Compare with current")),
  "mm-page-notices": page(MEMORY, {
    memory: detail({ state: "flagged", source: { removedAt: NOW - DAY, at: NOW - 3 * DAY, thread: "public" }, sourceWhere: "General" } as Partial<MemoryDetail["memory"]>, { adminReading: [{ admin: "Maya", since: NOW - 60_000, until: NOW + 30_000 }] as never, flags: 1 }),
    sync: {
      merges: ok({ ok: true, merges: [{ memoryId: ID, versionId: "v2" }] }),
      conflicts: ok({ ok: true, conflicts: [{ id: P1, memoryId: ID, name: "prefer-tabs", machine: "dev-laptop", harness: "claude-code", folderId: "f1", createdAt: NOW - DAY }] }),
    },
  }),
  "mm-page-edit": page(MEMORY, {}, click("Edit"), type("Title", ""), type("Text", ""), click("Save changes")),
  "mm-page-resource": page(MEMORY, {}, click("Add a resource"), click("Add resource")),
  "mm-page-resource-delete": page(MEMORY, {}, click("Delete checklist")),
  "mm-page-link": page(MEMORY, {}, click("Link a memory")),
  "mm-page-move": page(MEMORY, {}, click("Change project…")),
  "mm-page-delete": page(MEMORY, {}, click("Delete…")),
  "mm-page-version": page(MEMORY, {}, click("View", () => screen.getByTestId("memory-history"))),
  "mm-page-version-diff": page(MEMORY, {}, click("Compare with current")),
  "mm-page-restore": page(MEMORY, {}, click("Compare with current"), click("Restore this version…")),
  "mm-page-trashed": page(MEMORY, { memory: trashed }),
  "mm-page-compare": page(MEMORY, { api: { get: async (id: string) => (id === ID2 ? detail({ id: ID2, name: "test-before-push", body: BODY.replace("**tabs** in Go", "**spaces** everywhere") }) : trashed) } }, click("Compare the two")),
  "mm-page-member": page(MEMORY, { memory: projectMemory({}, { canClearMyFlag: false }), overview: { ...DASH, projects: [{ id: 3, name: "podium", maintainer: false, personal: 1, shared: 1 }] }, requests: { project: ok({ ...PROJECT_STATE, you: { ...PROJECT_STATE.you, maintainer: false, actsAsMaintainer: false, canDecide: false } }) } }),
  "mm-page-hidden": page(MEMORY, { memory: projectMemory({ state: "flagged" }, { flags: 3, flaggedBy: flagged, canClearFlags: true }) }),

  "mm-trash": page("#/me/memories/trash"),
  "mm-trash-empty": page("#/me/memories/trash", { api: { trash: ok({ ok: true, total: 0, page: 1, pageSize: 50, sort: "trashed", rows: [] }) } }),
  "mm-log": page("#/me/memories/log"),
  "mm-signed-out": { ...page("#/me/memories"), make: () => <MyMemoriesPage me={{ ...ME, signedIn: false, name: null, id: null }} brainOn api={memoriesFake({})} access={{ record: never }} rev={0} accessRev={0} now={NOW} /> },

  "mm-import": page("#/me/memories/import"),
  "mm-import-empty": page("#/me/memories/import", { sync: { imports: ok({ ok: true, uploads: [] }) } }),
  "mm-import-review": page("#/me/memories/import", {}, click("Review prefer-tabs.md")),
  "mm-import-edit": page("#/me/memories/import", {}, click("Review prefer-tabs.md"), click("Edit", dialog)),
  "mm-import-secret": page("#/me/memories/import", {}, click("Review tokens.md")),
  "mm-import-apply": page("#/me/memories/import", {}, click(/^Upload 1 and write/)),

  "mm-review": page("#/me/memories/review"),
  "mm-review-delete": page(`#/me/memories/review/${P2}`),
  "mm-review-merge": page(`#/me/memories/review/${P3}`),
  "mm-review-approve": page(`#/me/memories/review/${P2}`, { review: { approve: refuse("The memory changed. Read it again.") } }, click("Approve delete…"), click("Approve delete", alertDialog)),
  "mm-review-reject": page("#/me/memories/review", {}, click("Reject…")),
  "mm-review-start": page("#/me/memories/review", { review: { runs: ok({ ok: true, runs: [] }) } }),
  "mm-review-off": page("#/me/memories/review", { review: { settings: ok({ ok: true, reviewer: false, brainOn: true }), runs: ok({ ok: true, runs: [] }), proposals: ok({ ok: true, total: 0, page: 1, pageSize: 25, rows: [], counts: { open: 0, decided: 0 } }) } }),
  "mm-reviewer": page("#/me/memories/reviewer"),
  "mm-reviewer-brain-off": page("#/me/memories/reviewer", { review: { settings: ok({ ok: true, reviewer: false, brainOn: false }) } }),

  "mm-settings": page("#/me/memories/settings/memories"),
  "mm-settings-off": page("#/me/memories/settings/memories", { machinesOn: false }),
  "mm-settings-admin-off": page("#/me/memories/settings/memories", { brainOn: false, brain: { access: ok({ on: false, indexing: false, serverTime: NOW, reporters: MACHINES, projects: [], agents: [], others: [] }) } }),
  "mm-settings-ask": page("#/me/memories/settings/memories", {}, async () => {
    fireEvent.click(within(screen.getByRole("group", { name: "Mode on dev-laptop" })).getByRole("button", { name: "Memory" }));
    await settle();
  }),
  "mm-settings-relink": page("#/me/memories/settings/memories", {}, click("Re-link…")),

  "mm-tags": page("#/me/memories/settings/tags"),
  "mm-tags-rename": page("#/me/memories/settings/tags", {}, click("Rename lint"), type(/^New name for/, "Not A Tag"), click("Rename")),
  "mm-tags-merge": page("#/me/memories/settings/tags", {}, click("Rename lint"), type(/^New name for/, "style"), click("Rename")),
  "mm-tags-delete": page("#/me/memories/settings/tags", {}, click("Delete lint")),
  "mm-tags-none": page("#/me/memories/settings/tags", {}, type("Find a tag", "zzz")),
};
