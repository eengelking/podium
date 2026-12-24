// An automated accessibility check that runs in `npm test` (#636). axe-core runs over the console's pages and the
// published standards pages in jsdom and fails on any violation not listed as known below. jsdom has no layout, so
// the rules that need one (color contrast, target size) cannot run here; `docs/standards/accessibility.html` lists
// the manual pass that covers them, and the real-browser scan found them (#636).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import axe from "axe-core";
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { FleetView } from "./FleetApp";
import { NoticeCorner } from "./components/NoticeCorner";
import { NoticeDock } from "./components/NoticeDock";
import { useCornerNotices } from "./components/noticeStore";
import { GroupNotices } from "./GroupNotices";
import { PinNotices } from "./PinNotices";
import { ChatPinStrip, ChatPinnedView } from "./components/ChatPins";
import { ChatSidePanel, type SideTab } from "./components/ChatSidePanel";
import { ChatMembersView } from "./components/ChatMembers";
import { ChatSearchField, ChatSearchPane, type SearchContext } from "./components/ChatSearch";
import { NO_FILTERS, type SearchFilters } from "./chatSearch";
import type { ChatApi } from "./chatData";
import { useState } from "react";
import { AdminReadBanners, BeforeRead, MemberReadBanner, ReadWarning } from "./components/GroupChannelReads";
import { HistoryView } from "./HistoryView";
import { AdminView } from "./admin/AdminView";
import { fakeServer } from "./admin/fakeAdmin";
import { atWall, stateFrom } from "./testState";
import { makeSession } from "./fixtures";
import { MyReportersPage } from "./MyReporters";
import { MemoryPane } from "./components/MemoryPane";
import { FolderList } from "./BrainFolders";
import { SettingsMemoriesPage } from "./SettingsMemories";
import { SettingsTagsPage } from "./SettingsTags";
import { MemoriesDialog } from "./BrainSwitches";
import { MemoryPage } from "./MemoryPage";
import { MemoryListPage } from "./MemoryList";
import { ImportPage } from "./ImportPage";
import { ConflictsPage, PausedPage } from "./SyncPages";
import { RequestsAllPage } from "./RequestsAllPage";
import type { MaintainedRequests, MemoriesApi, MemoryDetail, OffersApi, RequestsApi, ReviewApi, SyncApi, SyncFolder } from "./respondApi";
import { RequestReadsProvider } from "./requestReads";
import { RespondProvider } from "./useRespond";
import type { RespondApi, PeersApi, RequestReadRecord } from "./respondApi";
import type { PeersRead } from "./peers";
import type { MyPeers } from "./useMyPeers";
import type { RefusedReporters } from "./useRefusedReporters";

// A scan takes 15 to 280 ms on an idle machine, and themes.html timed out at the 5 second default when four test runs shared it.
vi.setConfig({ testTimeout: 30000 });

const TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"];
/** Rules jsdom cannot judge: they need layout or paint. */
const NEEDS_LAYOUT = ["color-contrast", "target-size", "scrollable-region-focusable", "link-in-text-block"];

/**
 * Violations that are known and explained, by rule and by page. A page may have its own and nothing else. Each one is
 * tracked in #636 or the issue it names; remove the entry when the finding is fixed.
 */
const SEPARATORS = "region"; // the two resize separators sit between landmarks; they are controls, not content
const CARD_COPY = "nested-interactive"; // the wall card's copy control sits inside the card's button (#759)

async function violations(root: Element | Document, known: string[] = []) {
  const r = await axe.run(root as axe.ElementContext, {
    runOnly: { type: "tag", values: TAGS },
    rules: Object.fromEntries(NEEDS_LAYOUT.map((id) => [id, { enabled: false }])),
  });
  return r.violations.filter((v) => !known.includes(v.id)).map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
}

class QuietSource {
  onerror = null;
  readyState = 1;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  localStorage.clear();
  atWall();
  document.documentElement.lang = "en";
  vi.stubGlobal("EventSource", QuietSource);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "#/");
});

const sessions = [makeSession({ id: "s1", name: "api-refactor" }), makeSession({ id: "s2", name: "billing", status: "waiting", waitReason: "input" })];
const state = () => stateFrom({ sessions });

describe("axe on the console's pages (#636)", () => {
  it("Settings > Memories, a question a switch asks, and Re-link (#1689)", async () => {
    const reporters = [
      { key: "k1", machine: "dev-laptop", os: "macOS", version: "1.8.0", option: "memory", mode: "sync", on: true, access: "readwrite", syncDirection: "both", importAsked: false, effective: "sync", canWrite: true },
      { key: "k2", machine: "build-pi", os: "Linux", version: "1.8.0", option: "off", mode: "sync", on: false, access: "read", syncDirection: "off", importAsked: false, effective: "off", canWrite: false },
    ];
    const folder = { reporterKey: "k1", machine: "dev-laptop", harness: "claude-code", folderId: "f1", label: "A folder that moved", files: 3, state: "moved", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: null, index: { all: { files: 1, bytes: 1 }, pinned: { files: 0, bytes: 0 } }, relinkTo: [{ folderId: "f2", label: "The podium-old folder", files: 14 }] };
    const api = { access: async () => ({ on: true, reporters, projects: [], agents: [], others: [] }) } as never;
    const sync = { folders: async () => ({ ok: true, folders: [folder], projects: [{ id: 3, name: "podium" }] }) } as never;
    const { container } = render(
      <div className="podium adminv">
        <main>
          <SettingsMemoriesPage api={api} sync={sync} brainOn rev={0} sessions={[]} now={Date.now()} />
        </main>
      </div>,
    );
    await screen.findByTestId("settings-folders");
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(within(screen.getByRole("group", { name: "Mode on dev-laptop" })).getByRole("button", { name: "Memory" }));
    expect(await violations(document.body, ["region"])).toEqual([]);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Re-link…" }));
    expect(await violations(document.body, ["region"])).toEqual([]);
  });

  it("the Status tab of a machine that is offline, with changes waiting (#1693)", async () => {
    const r = {
      key: "k1", machine: "build-box", os: "Linux", version: "1.8.0", option: "memory", mode: "memory", on: true, access: "readwrite", syncDirection: "off", importAsked: false, effective: "memory", canWrite: true, outbox: 1, state: "silent", lastSeenAt: 0,
      status: { line: "podium 1.8.0 ● 1 live", copy: { at: 0, memories: 3 }, waiting: 1, outbox: [{ name: "feedback_a-note", kind: "create" as const, at: 0 }], reportedAt: 0 },
    } as const;
    const data = { on: true, indexing: false, serverTime: 3_600_000, reporters: [r], projects: [], agents: [], others: [] };
    const state = { data, loadErr: "", err: "", said: "", version: 0, refresh: async () => {} } as never;
    render(<MemoriesDialog reporterKey="k1" state={state} adminOn sessions={[]} opener={null} tab="status" onClose={() => {}} />);
    expect(screen.getByRole("heading", { name: "Outbox: 1 waiting to be sent" })).toBeInTheDocument();
    expect(await violations(document.body, ["region"])).toEqual([]);
  });

  it("Settings > Tags, a tag being renamed, the merge question and the delete question (#1689)", async () => {
    const rows = [
      { tag: "lint", yours: 2, others: 1, projects: [{ id: 3, name: "podium" }, { id: null, name: "Global" }] },
      { tag: "workflow", yours: 0, others: 1, projects: [{ id: 3, name: "podium" }] },
    ];
    const api = { tags: async () => ({ ok: true, tags: rows }) } as never;
    const { container } = render(
      <div className="podium adminv">
        <main>
          <SettingsTagsPage api={api} rev={0} projects={[{ id: 3 }]} />
        </main>
      </div>,
    );
    await screen.findByTestId("tags-list");
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Rename lint" }));
    fireEvent.change(screen.getByRole("textbox", { name: "New name for lint" }), { target: { value: "Bad Tag" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(await violations(container, [])).toEqual([]);
    fireEvent.change(screen.getByRole("textbox", { name: "New name for lint" }), { target: { value: "workflow" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(await violations(document.body, ["region"])).toEqual([]);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Delete lint" }));
    expect(await violations(document.body, ["region"])).toEqual([]);
  });

  it("the wall", async () => {
    const { container } = render(<FleetView state={state()} />);
    expect(await violations(container, [SEPARATORS, CARD_COPY])).toEqual([]);
  });

  it("the lower-right notice with its pager, the notifications area, and the list of every notice (#1547)", async () => {
    const sev = ["info", "warn", "crit", "info"] as const;
    function Place() {
      useCornerNotices(sev.map((severity, i) => ({ id: String(i), severity, name: `Notice ${i}`, body: `Body ${i}`, onClose: () => {}, actions: <a href="#/admin/settings">Open it</a> })));
      return null;
    }
    const { container } = render(
      <div className="podium">
        <Place />
        <main>
          <NoticeDock />
        </main>
        <NoticeCorner />
      </div>,
    );
    expect(container.querySelectorAll(".cnote")).toHaveLength(1);
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(screen.getByTestId("notice-bell"));
    const open = screen.getByRole("dialog", { name: "Notifications" });
    expect(open.querySelectorAll(".cnote")).toHaveLength(4);
    expect(await violations(document.body, ["region"])).toEqual([]);
  });

  it("the notices of a group channel change: a member's with Acknowledge and the removed person's with only an X (#1488)", async () => {
    const at = Date.now();
    const base = { groupId: 1, group: "platform-team", personName: "Ines", byName: "Dana", byAdmin: true, at };
    const a = {
      read: async () => ({ ok: true as const, serverTime: at, total: 2, notices: [{ ...base, id: 1, action: "added" as const, kind: "member" as const, severity: "info" as const, closeOnly: false }, { ...base, id: 2, action: "removed" as const, kind: "removed" as const, severity: "critical" as const, closeOnly: true }] }),
      acknowledge: async () => ({ ok: true as const }),
    };
    const { container, findAllByTestId } = render(
      <div className="podium">
        <GroupNotices api={a} on rev={0} />
        <NoticeCorner />
      </div>,
    );
    // The popup shows one, the critical first; the member's is the next page of it.
    expect(await findAllByTestId("group-notice")).toHaveLength(1);
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await violations(container, [])).toEqual([]);
  });

  it("Chat's right panel on each tab, the strip of pins, and a pin notice (#1036)", async () => {
    const at = Date.now();
    const pin = (i: number, byId: number) => ({ messageId: `m${i}`, pinnedBy: { id: byId, name: byId === 1 ? "Ed" : "Maya" }, pinnedAt: at - i, message: { id: `m${i}`, authorName: "Maya", mine: false, text: `Pinned text ${i}` } });
    const items = Array.from({ length: 30 }, (_, i) => pin(i, i % 2 ? 1 : 2));
    const api = {
      pins: async (_p: string, page: number, size: number) => ({ ok: true as const, items: items.slice((page - 1) * size, page * size), total: items.length, page, size }),
      pinNotices: async () => ({ ok: true as const, serverTime: at, total: 1, notices: [{ id: 1, thread: "group", messageId: "m1", where: "My group", byName: "Dana", byAdmin: true, yours: true, severity: "warning" as const, text: "Dana (an Admin) removed your pin of a message in My group.", at }] }),
      acknowledgePinNotice: async () => ({ ok: true as const }),
    } as unknown as ChatApi;
    const place = { path: "/channels/group", owner: null, label: "My group" };
    const me = { id: 1, admin: false };
    function Panel() {
      const [tab, setTab] = useState<SideTab>("members");
      return (
        <div className="ch-split mem-open">
          <section className="ch-thread" aria-label="My group">
            <ChatPinStrip label="My group" items={items.slice(0, 3)} total={items.length} me={me} busy={null} controls="ch-members" onUnpin={() => {}} onBlocked={() => {}} onShowAll={() => setTab("pinned")} />
          </section>
          <ChatSidePanel
            id="ch-members"
            label="My group"
            tab={tab}
            onTab={setTab}
            onClose={() => {}}
            members={{ count: 1, view: <ChatMembersView members={[{ key: "you", kind: "you", name: "Ed", line: "Owner", state: null, word: null }]} partial={false} menu={null} mention={false} reading={false} onMenu={() => {}} onMenuClose={() => {}} onPick={() => {}} /> }}
            pinned={{ count: items.length, view: <ChatPinnedView api={api} place={place} rev={0} me={me} busy={null} onUnpin={() => {}} onBlocked={() => {}} /> }}
            thread={{ view: <p>No thread is open.</p> }}
          />
        </div>
      );
    }
    const { container, findAllByTestId } = render(
      <div className="podium adminv">
        <main>
          <Panel />
        </main>
        <PinNotices api={api} on rev={0} />
        <NoticeCorner />
      </div>,
    );
    expect(await findAllByTestId("pin-notice")).toHaveLength(1);
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(screen.getByRole("tab", { name: /^Pinned/ }));
    expect(await findAllByTestId("chat-pinned-row")).toHaveLength(30);
    expect(await violations(container, [])).toEqual([]);
  });

  it("Chat's search: the field, the start page, results with pinned first and the pager, an Admin's picked channel with its warning and red note, and the admin secret (#1036)", async () => {
    const at = Date.now();
    const hits = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, audience: "public" as const, thread: i % 2 ? "public" : "gch:7", at: at - i * 60_000, pinned: i < 2, authorKind: "person" as const, author: "person:2", authorName: "Maya", text: `The retry loop, note ${i}. See #1521.`, editedAt: null }));
    const api = {
      search: async (route: string, body: { offset: number; limit: number; picked?: number[] }) => {
        const mine = hits.filter((h) => (route === "group-channels") === h.thread.startsWith("gch:") && (route === "public" || route === "group-channels"));
        return { ok: true as const, audience: "public" as const, items: mine.slice(body.offset, body.offset + body.limit), total: mine.length, offset: body.offset, limit: body.limit };
      },
      searchReading: async (picked: number[]) => ({ ok: true as const, channels: picked }),
    } as unknown as ChatApi;
    const ctx: SearchContext = {
      conversations: [
        { thread: "public", name: "General", audience: "public" },
        { thread: "gch:7", name: "data-ml", audience: "gchannel", other: { groupId: 7, members: 2 } },
      ],
      authors: [{ kind: "person", id: 2, name: "Maya" }],
      nameOf: (t) => (t === "public" ? "General" : t === "gch:7" ? "data-ml" : null),
      readAs: null,
      secret: false,
      as: "Dana",
    };
    function Search(p: { query: string; secret?: boolean; filters?: SearchFilters }) {
      const [filters, setFilters] = useState<SearchFilters>(p.filters ?? NO_FILTERS);
      return (
        <div className="ch-split" data-pane="thread">
          <nav className="ch-side" aria-label="Chat">
            <ChatSearchField value={p.query} onChange={() => {}} onSearch={() => {}} />
          </nav>
          <ChatSearchPane api={api} query={p.query} run={1} filters={filters} onFilters={setFilters} ctx={{ ...ctx, secret: !!p.secret }} rev={0} onOpen={() => {}} onClear={() => {}} onBack={() => {}} onSaid={() => {}} focus={0} />
        </div>
      );
    }
    const wrap = (node: React.ReactNode) => render(<div className="podium adminv"><main>{node}</main></div>);
    let view = wrap(<Search query="" />);
    expect(await violations(view.container, [])).toEqual([]);
    cleanup();
    view = wrap(<Search query="retry loop" />);
    expect(await view.findAllByTestId("chat-search-hit")).toHaveLength(30);
    expect(await violations(view.container, [])).toEqual([]);
    cleanup();
    view = wrap(<Search query="retry" filters={{ ...NO_FILTERS, conversations: [ctx.conversations[1]!] }} />);
    fireEvent.click(await view.findByTestId("chat-search-ask"));
    expect(await violations(view.baseElement, ["region"])).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Search and tell 2 members" }));
    expect(await view.findByTestId("chat-search-admin-reading")).toBeInTheDocument();
    expect(await violations(view.container, [])).toEqual([]);
    cleanup();
    view = wrap(<Search query="retry" secret />);
    expect(view.getByTestId("chat-search-secret")).toBeInTheDocument();
    expect(await violations(view.container, [])).toEqual([]);
  });

  it("an Admin's read of a group channel: the page before the read, the warning, and the banners of a read, a sole Admin and a channel with no members (#1490)", async () => {
    const other = { id: "gch:7", groupId: 7, name: "docs-team", members: 3, adminReading: [] };
    const note = { channel: "docs-team", told: 0, empty: true, unreachable: true, sole: true };
    const { container } = render(
      <div className="podium">
        <BeforeRead other={other} secret={false} readers={[]} records={[{ admin: "Priya", startedAt: Date.now() - 60_000, lastSeenAt: Date.now() - 60_000, kind: "read" }]} onOpen={() => {}} onBack={() => {}} />
        <AdminReadBanners name="docs-team" note={note} onStop={() => {}} />
        <AdminReadBanners name="docs-team" note={{ ...note, sole: false, unreachable: false }} onStop={() => {}} />
        <MemberReadBanner readers={[{ admin: "Root", since: Date.now() - 1000, until: Date.now() + 30_000 }]} />
      </div>,
    );
    expect(screen.getByTestId("chat-group-sole-admin")).toBeInTheDocument();
    // Two stop buttons share one test id on this page only because two banners are drawn side by side to check them both.
    expect(await violations(container, ["region"])).toEqual([]);
    cleanup();
    const warning = render(<ReadWarning name="docs-team" members={3} as="Root" onCancel={() => {}} onRead={() => {}} />);
    expect(screen.getByTestId("chat-group-warning")).toBeInTheDocument();
    expect(await violations(warning.baseElement, ["region"])).toEqual([]);
    cleanup();
    const search = render(<ReadWarning name="" members={0} as="Root" search onCancel={() => {}} onRead={() => {}} />);
    expect(await violations(search.baseElement, ["region"])).toEqual([]);
  });

  it("the wall with the Wall options drawer open (#1129)", async () => {
    const { container, getByRole } = render(<FleetView state={state()} />);
    fireEvent.click(getByRole("button", { name: "Wall options" }));
    expect(getByRole("button", { name: "Hide wall options" })).toHaveAttribute("aria-expanded", "true");
    expect(await violations(container, [SEPARATORS, CARD_COPY])).toEqual([]);
  });

  it("an orchestrator's page", async () => {
    window.history.replaceState(null, "", "#/?open=s1");
    const { container } = render(<FleetView state={state()} />);
    expect(await violations(container, [SEPARATORS])).toEqual([]);
  });

  it("the board", async () => {
    const { container } = render(<FleetView board state={state()} />);
    expect(await violations(container, [])).toEqual([]);
  });

  it("Traffic and My reporters", async () => {
    const t = render(<FleetView traffic state={state()} />);
    expect(await violations(t.container, [])).toEqual([]);
    t.unmount();
    const m = render(<FleetView myReporters state={state()} />);
    expect(await violations(m.container, [])).toEqual([]);
  });

  it("My usage, signed in, with its five sections drawn (#726)", async () => {
    const reply = (report: string, key: string) => ({
      report, from: "2026-09-21", to: "2026-10-20", by: "day", tz: "Europe/Berlin", basedOn: "rollups", oldestDay: "2026-03-02", partial: false,
      columns: [{ key: "period", label: "Period", unit: "date" }, { key: "key", label: key, unit: "text" }, { key: "sessions", label: "Sessions", unit: "count" }, { key: "costUsd", label: "Cost (USD)", unit: "usd" }, { key: "count", label: "Failures", unit: "count" }, { key: "calls", label: "Calls", unit: "count" }],
      rows: [{ period: "2026-10-05", key: "podium", sessions: 3, costUsd: 4.5, count: 2, calls: 9 }], total: { sessions: 3, costUsd: 4.5, count: 2, calls: 9 }, harnesses: ["claude-code"],
    });
    const client = { get: async (path: string) => reply(path.split("?")[0]!.replace("/reports/", ""), "Name"), text: async () => "" } as never;
    const api = { me: async () => ({ enabled: true, signedIn: true, name: "Ed", id: 1, admin: false, myUsage: true }) } as never;
    const { container } = render(<FleetView myUsage state={stateFrom({ sessions, features: { "my-usage": true } })} respondApi={api} usageClient={client} />);
    await screen.findByRole("table", { name: "Tool calls" });
    expect(await violations(container, [SEPARATORS])).toEqual([]);
  });

  it("History", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/history?day=")
          ? new Response(JSON.stringify({ day: "2026-10-10", sessions: [], total: 0, page: 1, pageSize: 20 }), { status: 200 })
          : new Response("{}", { status: 404 }),
      ),
    );
    const { container } = render(<HistoryView initialDay="2026-10-10" />);
    expect(await violations(container, [])).toEqual([]);
  });

  it("Requests across projects, with a pending list (#1680)", async () => {
    const row: MaintainedRequests["rows"][number] = {
      id: "r1", action: "update", projectId: 3, projectName: "podium", memoryId: "m1", name: "feedback_api-errors", requester: { id: 7, name: "Sam Okafor" }, mine: false, baseVersion: "v4", sourceMemory: null, targetMemory: null, linkKind: null,
      state: "open", stale: true, requestReason: null, decisionReason: null, createdAt: 1_800_000_000_000, decidedAt: null, decidedBy: null, decidedByName: null, outcomeSeen: false, warnings: { address: 1, path: 1 },
      requestedByAgentName: null, decidedByAgentName: null, baseVersionNumber: 4, currentVersionNumber: 5,
    };
    const api = { maintained: async (): Promise<MaintainedRequests> => ({ ok: true, projects: [{ id: 3, name: "podium" }], total: 1, page: 1, pageSize: 50, counts: { pending: 1, decided: 0 }, rows: [row] }) } as unknown as RequestsApi;
    const { container } = render(<RequestsAllPage api={api} meId={4} rev={0} />);
    await screen.findByRole("table", { name: "Pending requests, newest first" });
    expect(await violations(container, [])).toEqual([]);
  });

  it("Admin > Archived channels, with its list, the unarchive dialog and its refusal (#1511)", async () => {
    const s = fakeServer({ unlocked: true, people: 0 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true }, { id: 9, name: "crew" });
    s.archived = [{ id: 2, name: "crew-1800000000002", group: "crew", archivedAt: 1_800_000_000_002, archivedById: 5, archivedByName: "Dana", people: 3, messages: 12, request: null }];
    const { container, findByRole, getByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: /^Archived channels/ }));
    await findByRole("table", { name: "Archived channels" });
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(getByRole("menuitem", { name: "Unarchive" }));
    fireEvent.click(within(getByRole("dialog")).getByRole("button", { name: "Unarchive channel" }));
    await findByRole("alert");
    expect(await violations(document.body, [])).toEqual([]);
  });

  it("Admin > Archived channels, with a request open, the Actions menu's reasons and the permanent-delete question (#1496)", async () => {
    const s = fakeServer({ unlocked: true, people: 3 });
    s.groups.push({ id: 1, name: "Administrators", builtIn: true });
    for (const p of s.people) p.groupIds = [1];
    s.me = 2;
    const open = { state: "open" as const, requestedAt: Date.now() - 86_400_000, requestedById: 1, requestedByName: "person-000", expiresAt: Date.now() + 6 * 86_400_000, endedAt: null, endedById: null, endedByName: null, adminsAtStart: 3, approved: [{ id: 1, name: "person-000" }], pending: [{ id: 2, name: "person-001" }, { id: 3, name: "person-002" }] };
    const ended = { ...open, state: "refused" as const, endedAt: Date.now(), endedById: 3, endedByName: "person-002", pending: [] };
    s.archived = [
      { id: 2, name: "crew-1800000000002", group: "crew", archivedAt: 1_800_000_000_002, archivedById: 5, archivedByName: "Dana", people: 3, messages: 12, request: open },
      { id: 3, name: "docs-1800000000003", group: "docs", archivedAt: 1_800_000_000_003, archivedById: 5, archivedByName: "Dana", people: 2, messages: 4, request: ended },
    ];
    const { container, findByRole, findByText, getAllByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: /^Archived channels/ }));
    await findByRole("table", { name: "Archived channels" });
    await findByText("Pending");
    await findByText("Refused");
    expect(await violations(container, [])).toEqual([]);
    // The last approval's question, opened from a request one Admin short.
    s.archived[0]!.request!.pending = [{ id: 2, name: "person-001" }];
    s.archived[0]!.request!.approved = [{ id: 1, name: "person-000" }, { id: 3, name: "person-002" }];
    fireEvent.click(await findByRole("button", { name: "Group" }));
    await waitFor(() => expect(getAllByRole("menuitem", { name: "Approve", hidden: true }).some((b) => !(b as HTMLButtonElement).disabled)).toBe(true));
    fireEvent.click(getAllByRole("menuitem", { name: "Approve", hidden: true }).find((b) => !(b as HTMLButtonElement).disabled)!);
    await findByRole("dialog");
    expect(await violations(document.body, [])).toEqual([]);
  });

  it("Admin > Reporting > Tools, with an MCP server opened in the calls and in the failures (#720, #721)", async () => {
    fakeServer({ unlocked: true });
    const { container, findByRole, getAllByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: "Tools" }));
    await findByRole("table", { name: "Reporters by harness version and period" });
    await findByRole("table", { name: "Call duration by tool" });
    for (const server of getAllByRole("button", { name: /github/ })) fireEvent.click(server);
    expect(await violations(container, [])).toEqual([]);
  });

  it("Admin > Reporting > Sessions, with its length, waiting, agent and depth sections (#722)", async () => {
    fakeServer({ unlocked: true });
    const { container, findByRole, getByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: "Sessions" }));
    await findByRole("table", { name: "Agent chain depth" });
    await findByRole("table", { name: "Waiting by reason" });
    expect(getByRole("img", { name: /Time waiting on people/ })).toBeTruthy();
    expect(await violations(container, [])).toEqual([]);
  });

  it("Admin > Reporting > Sessions, with the answers sent through Podium and the wait before them (#725)", async () => {
    fakeServer({ unlocked: true });
    const { container, findByRole, getByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: "Sessions" }));
    await findByRole("table", { name: "Answers sent through Podium by day" });
    await findByRole("table", { name: "Wait before an answer, by kind" });
    expect(getByRole("img", { name: /Answers sent through Podium per day/ })).toBeTruthy();
    expect(await violations(container, [])).toEqual([]);
  });

  it("Admin > Reporting > Usage, with people per day and the busiest hours as a chart and as a table (#722)", async () => {
    fakeServer({ unlocked: true });
    const { container, findByRole, getByRole } = render(<AdminView />);
    fireEvent.click(await findByRole("button", { name: "Usage" }));
    await findByRole("table", { name: "Sessions per person per day" });
    await findByRole("img", { name: /Most sessions live at once by hour of day/ });
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(getByRole("button", { name: "Table" }));
    await findByRole("table", { name: "Most sessions live at once by hour of day" });
    expect(await violations(container, [])).toEqual([]);
  });

  it("Admin > Reporters, an Admin's list of requests, its confirmation and the open words with the red banner (#1389)", async () => {
    const end = (machine: string, name: string | null) => ({ machine, name });
    const studio = { key: "9f3a1c7d2e40", machine: "studio-m2", owner: "Dana", adminSecret: false, os: "macOS 26.1", peers: true, version: "0.16.0" };
    const ci = { key: "lnx01", machine: "ci-01", owner: "Dana", adminSecret: false, os: "Ubuntu 24.04", peers: true, version: "0.16.0" };
    const s = fakeServer({ unlocked: true });
    s.features["peer-messaging"] = true;
    s.peerLimits = { roundTrips: 10, perMinute: 6, maxChars: 20_000, retainDays: 30 };
    s.peers = {
      reporters: [studio, ci],
      rights: [],
      trust: false,
      viewer: "Root",
      requests: [
        { id: "p1", kind: "proposal", at: 70_000, from: end("studio-m2", null), to: end("ci-01", null), fromKey: studio.key, toKey: ci.key, level: "see", by: "Admin", text: null, reason: null },
        { id: "m1", kind: "message", at: 90_000, from: end("studio-m2", "api-refactor"), to: end("ci-01", "release-notes"), fromKey: studio.key, toKey: ci.key, level: null, by: "api-refactor", text: "The v2 invoice routes are in. Should I?", reason: null },
      ],
    };
    const { container } = render(<AdminView />);
    fireEvent.click(await screen.findByRole("button", { name: /^Reporters/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Open details for studio-m2" }));
    await screen.findByRole("region", { name: /Requests waiting for/ });
    expect(await violations(container, [])).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /^Read message…/ }));
    const dialog = await screen.findByRole("dialog");
    expect(await violations(document.body, [])).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Read and tell Dana" }));
    await screen.findByTestId("admin-request-banner");
    expect(await violations(document.body, [])).toEqual([]);
  });

  it("My reporters with an Admin's read notices and record lines (#1389)", async () => {
    const T0 = Date.now();
    const rec = (id: string, live: boolean): RequestReadRecord => ({
      id, requestId: "m1", admin: "Dana", startedAt: T0 - 60_000, lastSeenAt: T0, live, until: T0 + 30_000, unseen: false, what: "message", from: "api-refactor", to: "release-notes", level: null, sessions: ["a", "b"],
      doing: "reading a held message in your Podium conversation between api-refactor and release-notes", did: "read a held message in your Podium conversation between api-refactor and release-notes",
    });
    const records = [rec("r1", true), rec("r2", false), rec("r3", false), rec("r4", false), rec("r5", false)];
    const me = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
    const fake = {
      requestReads: async () => ({ ok: true as const, serverTime: T0, records }),
      requestReadsSeen: async (ids: string[]) => ({ ok: true as const, seen: ids.length }),
      me: async () => me, signIn() {}, signOut() {},
    };
    const peers = {
      data: { enabled: true, owner: "Ed", requests: [], reporters: [], rights: [], serverTime: T0, serverStartedAt: 0, defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} }, limits: { server: { roundTrips: 10, perMinute: 6, maxChars: 20000 }, effective: { roundTrips: 10, perMinute: 6, maxChars: 20000 } } } as unknown as PeersRead,
      loadError: null, skew: 0, reload: async () => {}, change: async () => null,
    } as MyPeers;
    const { container } = render(
      <RespondProvider flagsOn peersOn api={fake as unknown as RespondApi}>
        <RequestReadsProvider rev={0}>
          <MyReportersPage me={me} peersOn peers={peers} api={{} as PeersApi} now={T0} />
        </RequestReadsProvider>
      </RespondProvider>,
    );
    await screen.findByRole("button", { name: /Show 1 more read/ });
    expect(await violations(container, [])).toEqual([]);
  });

  it("My reporters with a Revoked row, its disabled switch and the callout that says how to connect it again (#684)", async () => {
    const T0 = Date.now();
    const me = { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false };
    // One live reporter too, so the Revoked row is drawn in the full table and not only on its own.
    const live = { key: "k1", machine: "ed-mbp", owner: "Ed", adminRespond: false, adminSecret: false, os: "macOS 26.1", peers: true, version: "1.2.0", reporterName: "podium-reporter", state: "reporting", lastSeenAt: T0 - 40_000, compat: "ok", live: [] };
    const peers = {
      data: { enabled: true, owner: "Ed", requests: [], reporters: [live], rights: [], serverTime: T0, serverStartedAt: 0, defaults: { trust: false, onRequest: "ask", newSend: "ask", limits: {} }, limits: { server: { roundTrips: 10, perMinute: 6, maxChars: 20000 }, effective: { roundTrips: 10, perMinute: 6, maxChars: 20000 } } } as unknown as PeersRead,
      loadError: null, skew: 0, reload: async () => {}, change: async () => null,
    } as MyPeers;
    const refused = {
      data: { refused: [{ source: "192.0.2.77", machineName: "office-pc", reason: "token over plain HTTP", firstAt: T0 - 3_600_000, lastAt: T0 - 60_000, count: 4 }], retainDays: 30, serverTime: T0 },
      loadError: null,
    } as unknown as RefusedReporters;
    const { container } = render(<MyReportersPage me={me} peersOn peers={peers} api={{} as PeersApi} now={T0} refused={refused} />);
    // The rows are drawn, or the scan below would pass on a page that never had them.
    expect(screen.getByText("Revoked")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Admin may respond on office-pc" })).toBeDisabled();
    expect(screen.getByRole("group", { name: "To connect this machine again" })).toBeInTheDocument();
    expect(await violations(container, [])).toEqual([]);
  });

  // The sync of memory files in the console (#1411): each page and state with something on it, the questions that open over them, and the notice a merge leaves.
  describe("the sync of memory files (#1411)", () => {
    const NOW = 1_800_000_000_000;
    const item = (pos: number, over: object = {}) => ({ pos, name: `file-${pos}.md`, memoryId: null, scan: null, approved: false, type: "feedback", title: `Title ${pos}`, description: `About ${pos}`, body: "", tags: [], write: false, origin: null, ...over });
    const upload = (over: object = {}) => ({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", kind: "import", reporterKey: "k1", machine: "ed-mbp", memoryMode: false, harness: "claude-code", folderId: "f1", createdAt: NOW - 86_400_000, endsAt: NOW + 6 * 86_400_000, items: [item(0), item(1), item(2, { scan: "aws-key" })], ...over });
    const rec = (body: string) => ({ type: "feedback", name: "Prefer tabs", description: "When editing", body, tags: [], resources: [] });
    const folder = (over: Partial<SyncFolder> = {}): SyncFolder => ({
      reporterKey: "k1", machine: "ed-mbp", harness: "claude-code", folderId: "f1", label: "The podium memory folder", files: 12, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: NOW - 600_000,
      index: { all: { files: 12, bytes: 19_800 }, pinned: { files: 2, bytes: 1_600 } }, relinkTo: [], ...over,
    });
    const syncOf = (over: Record<string, unknown> = {}) =>
      ({
        imports: vi.fn(async () => ({ ok: true, uploads: [upload(), upload({ id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", kind: "pause", items: [item(0, { memoryId: "m1", title: "Prefer tabs" })] })] })),
        waiting: vi.fn(async () => ({ ok: true, uploads: [] })),
        approve: vi.fn(async () => ({ ok: true, approved: 1 })),
        discard: vi.fn(async () => ({ ok: true })),
        folders: vi.fn(async () => ({ ok: true, projects: [{ id: 3, name: "podium" }], folders: [folder(), folder({ folderId: "f2", label: "A folder that moved", state: "moved", relinkTo: [{ folderId: "f1", label: "The podium memory folder", files: 12 }] }), folder({ folderId: "f3", label: "First one", state: "first" })] })),
        setFolder: vi.fn(async () => ({ ok: true })),
        relink: vi.fn(async () => ({ ok: true, folderId: "f1" })),
        conflicts: vi.fn(async () => ({ ok: true, conflicts: [{ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", memoryId: "m1", name: "Prefer tabs", machine: "ed-mbp", harness: "claude-code", folderId: "f1", createdAt: NOW - 3600_000 }] })),
        conflict: vi.fn(async () => ({ ok: true, conflict: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", memoryId: "m1", machine: "ed-mbp", harness: "claude-code", folderId: "f1", createdAt: NOW }, base: rec("one\ntwo"), baseAt: NOW - 86_400_000, server: rec("one\nTWO"), local: rec("one\ntwo!"), draft: rec("one\n<<<<<<< file\ntwo!\n=======\nTWO\n>>>>>>> server"), clean: false, fields: ["body"], parts: { fields: [], tags: null, body: [{ kind: "same", lines: ["one"] }, { kind: "conflict", line: 1, base: ["two"], local: ["two!"], server: ["TWO"] }] } })),
        resolve: vi.fn(async () => ({ ok: true })),
        merges: vi.fn(async () => ({ ok: true, merges: [{ memoryId: "11111111-1111-1111-1111-111111111111", versionId: "v2", createdAt: NOW }] })),
        mergeSeen: vi.fn(async () => ({ ok: true, cleared: true })),
        ...over,
      }) as unknown as SyncApi;

    it("Import, with a file that holds a secret and one that needs a tag, the Review window and the question before it is applied", async () => {
      const items = [item(0, { tags: ["web"], body: "A text" }), item(1, { body: "Another" }), item(2, { scan: "aws-key", body: "" }), item(3, { title: "labels", memoryId: "m1", write: true, origin: { by: "you", name: "Ed", at: NOW }, body: "x" })];
      const api = syncOf({ imports: vi.fn(async () => ({ ok: true, uploads: [upload({ items })] })), tags: vi.fn(async () => ({ ok: true, tags: [] })) });
      render(<main aria-label="My memories"><ImportPage api={api} rev={0} /></main>);
      await screen.findByTestId("import-card");
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Review file-0.md" }));
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
      fireEvent.click(screen.getByRole("button", { name: "Upload 1 and write 1…" }));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(await violations(document.body, [])).toEqual([]);
    });

    it("Paused syncs, and the question before the memories are deleted", async () => {
      render(<main aria-label="My memories"><PausedPage api={syncOf()} rev={0} /></main>);
      await screen.findByTestId("paused-card");
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: /Yes, delete/ }));
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      expect(await violations(document.body, [])).toEqual([]);
    });

    it("Conflicts with one open, in its three steps: nothing chosen with the save that waits, one chosen, and the whole result by hand", async () => {
      render(<main aria-label="My memories"><ConflictsPage api={syncOf()} rev={0} selected={null} /></main>);
      await screen.findByTestId("conflict");
      expect(screen.getByRole("button", { name: "Save the result" })).toHaveAttribute("aria-disabled", "true");
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getAllByRole("button", { name: "Keep this" })[0]!);
      fireEvent.click(screen.getByRole("button", { name: "Write it yourself" }));
      expect(await violations(document.body, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Edit the whole result" }));
      expect(await violations(document.body, [])).toEqual([]);
    });

    it("the Folders tab, with a folder that moved and the question that re-links it", async () => {
      const r = { key: "k1", machine: "ed-mbp", os: "macOS", version: "1.8.0", option: "sync", mode: "sync", on: true, access: "readwrite", syncDirection: "both", importAsked: false, effective: "sync", canWrite: true };
      const { container } = render(<FolderList r={r as never} api={syncOf()} rev={0} escape={{ current: null }} />);
      await screen.findByTestId("folders");
      expect(await violations(container, [])).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Re-link…" }));
      expect(screen.getByTestId("relink-ask")).toBeInTheDocument();
      expect(await violations(container, [])).toEqual([]);
    });

    it("a memory a sync merged by itself, with its notice", async () => {
      const detail = {
        ok: true,
        memory: { id: "11111111-1111-1111-1111-111111111111", kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.", tags: [], pinned: false, version: "v2", createdAt: NOW - 5_000, updatedAt: NOW - 2_000, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [], references: [], weight: 1 },
        links: [], versions: [{ id: "v2", t: NOW - 2_000, authorKind: "agent", authorName: "worker", current: true }], votes: { mine: null, events: 0, uses: 0 }, adminReading: [], flags: 0, flagsToHide: 3,
      } as unknown as MemoryDetail;
      const api = { get: vi.fn(async () => detail), log: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] })) } as unknown as MemoriesApi;
      const { container } = render(<MemoryPage api={api} sync={syncOf()} id="11111111-1111-1111-1111-111111111111" me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />);
      await screen.findByTestId("merge-notice");
      expect(await violations(container, [])).toEqual([]);
    });
  });

  it("a project's memory list with its filters, quick filters, selection bar, tags in place and Actions menu open (#1674)", async () => {
    const NOW = 1_800_000_000_000;
    const syncOf = () => ({ conflicts: vi.fn(async () => ({ ok: true, conflicts: [] })), waiting: vi.fn(async () => ({ ok: true, uploads: [] })), imports: vi.fn(async () => ({ ok: true, uploads: [] })), folders: vi.fn(async () => ({ ok: true, folders: [], projects: [] })) }) as unknown as SyncApi;
    const offers = { inbox: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, rows: [] })) } as unknown as OffersApi;
    const review = { proposals: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 100, counts: { open: 0, decided: 0 }, rows: [] })) } as unknown as ReviewApi;
    const mk = (i: number, over: object = {}) => ({ id: `0000000${i}-0000-0000-0000-000000000000`, kind: "personal", projectId: 3, type: "feedback", state: "active", name: `Memory ${i}`, description: "About it", tags: ["style"], pinned: i === 0, updatedAt: NOW - i * 86_400_000, lastUsed: i % 2 ? null : NOW - 3_600_000, checkedAt: i === 1 ? NOW : null, weight: 3 - i / 10, writtenByName: "Ed", mine: i !== 2, version: "v1", ...over });
    const rows = [mk(0), mk(1), mk(2, { state: "flagged", flaggers: 2 }), mk(3, { changeWaiting: true })];
    const api = { listAll: vi.fn(async () => ({ ok: true, total: rows.length, truncated: false, rows })), search: vi.fn(), edit: vi.fn() } as unknown as MemoriesApi;
    const { container } = render(<div className="adminv"><MemoryListPage api={api} access={{ record: vi.fn() }} sync={syncOf()} offers={offers} review={review} target={{ global: false, project: { id: 3, name: "podium", maintainer: false } }} admin={false} rev={0} accessRev={0} now={NOW} /></div>);
    await screen.findByTestId("memory-list");
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Memory 0" }));
    fireEvent.click(within(screen.getByText("Memory 0").closest("tr")!).getByText("Actions"));
    fireEvent.click(within(screen.getByText("Memory 1").closest("tr")!).getByRole("button", { name: /add or remove tags/ }));
    expect(await violations(container, [])).toEqual([]);
  });

  it("the Memory tab of the Activity window, with its searches, a long one and the pager (#1428)", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: `q${i}`, t: Date.now() - i * 60_000, sessionId: "s1", text: i === 0 ? "word ".repeat(80) : `search ${i}`, projectId: null, ms: 3, memories: i % 2 ? [{ id: `m${i}`, name: `feedback_${i}` }] : [], gone: i % 3 }));
    const api = { me: async () => ({ enabled: true, signedIn: true, name: "Ed", id: 1, admin: false }), signIn: vi.fn(), signOut: vi.fn() } as unknown as RespondApi;
    const { container } = render(
      <RespondProvider api={api} flagsOn>
        <div className="podium">
          <main>
            <MemoryPane s={makeSession({ id: "s1", owner: "Ed" })} every={5} fetchQueries={async () => ({ ok: true, total: 140, page: 1, pageSize: 25, rows })} />
          </main>
        </div>
      </RespondProvider>,
    );
    await screen.findByText("140 searches kept");
    expect(await violations(container, [])).toEqual([]);
  });

  it("the Admin lock screen", async () => {
    fakeServer();
    const { container, findByLabelText } = render(<AdminView />);
    await findByLabelText("Name");
    expect(await violations(container, [])).toEqual([]);
  });
});

describe("axe on the published standards pages (#636)", () => {
  // The heading order of a reference page skips from h1 to h3 (#636, to be decided with the maintainer, since the
  // pages change only through podium-standards-update). components.html is left out: it is 20 seconds of samples of
  // the pages scanned above, so the real-browser pass covers it.
  const STANDARDS_KNOWN = ["heading-order"];
  const dir = resolve(__dirname, "../../../docs/standards");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".html") && f !== "components.html")) {
    it(file, async () => {
      const doc = new DOMParser().parseFromString(readFileSync(resolve(dir, file), "utf8"), "text/html");
      document.title = doc.title;
      document.body.innerHTML = doc.body.innerHTML;
      expect(await violations(document.body, STANDARDS_KNOWN)).toEqual([]);
    });
  }
});
