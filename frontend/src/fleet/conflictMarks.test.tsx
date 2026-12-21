// A memory a sync found in conflict (#1677, SPEC 13.5 and 13.8, mockup/podium-align-my-memories.html sections 12 and 21): its row in the list says Conflict, and its page carries the bar that goes to the conflict.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryListPage } from "./MemoryList";
import { MemoryPage } from "./MemoryPage";
import { hashOf } from "./memoriesView";
import type { MemoriesApi, MemoryDetail, MemoryListRow, SyncApi } from "./respondApi";

afterEach(() => cleanup());

const ID = "11111111-1111-1111-1111-111111111111";
const CID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const NOW = 1_800_000_000_000;
const row = (over: Partial<MemoryListRow> = {}): MemoryListRow => ({ id: ID, kind: "personal", projectId: 3, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", tags: [], pinned: false, updatedAt: NOW - 1000, lastUsed: null, checkedAt: null, weight: 1, writtenByName: "worker", ...over });
const detail = (over: Partial<MemoryDetail["memory"]> = {}): MemoryDetail => ({
  ok: true,
  memory: { id: ID, kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.", tags: [], pinned: false, version: "v2", createdAt: NOW - 5_000, updatedAt: NOW - 2_000, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [], references: [], weight: 1, ...over },
  links: [], versions: [{ id: "v2", t: NOW - 2_000, authorKind: "agent", authorName: "worker", current: true }], votes: { mine: null, up: 0, down: 0, count: 0, uses: 0 }, adminReading: [], flags: 0, flagsToHide: 3,
});
const conflicts = (ids: string[]) => vi.fn(async () => ({ ok: true as const, conflicts: ids.map((memoryId) => ({ id: CID, memoryId, name: "Prefer tabs", machine: "build-box", harness: "claude-code", folderId: "f1", createdAt: NOW })) }));
const syncOf = (over: Partial<Record<keyof SyncApi, unknown>> = {}) => ({ conflicts: conflicts([ID]), merges: vi.fn(async () => ({ ok: true as const, merges: [] })), ...over }) as unknown as SyncApi;

describe("the state Conflict in a list", () => {
  const list = (rows: MemoryListRow[], sync: SyncApi) => {
    const api = { listAll: vi.fn(async () => ({ ok: true, total: rows.length, truncated: false, rows })) } as unknown as MemoriesApi;
    return render(<MemoryListPage api={api} access={{ record: vi.fn() }} sync={sync} target={{ global: true }} admin={false} rev={0} accessRev={0} now={NOW} />);
  };

  it("replaces Active with Conflict on the row of a memory in conflict, and only there", async () => {
    list([row(), row({ id: "22222222-2222-2222-2222-222222222222", name: "Other" })], syncOf());
    const badge = await screen.findByTestId("conflict-badge");
    expect(badge).toHaveTextContent("Conflict");
    expect(badge).toHaveClass("badge", "serious");
    expect(badge.closest("tr")).toHaveTextContent("Prefer tabs");
    const other = screen.getByText("Other").closest("tr")!;
    expect(within(other).getByText("Active")).toBeInTheDocument();
    // The state is a shape and a word: the conflict one has its shape.
    expect(badge.querySelector("svg")).not.toBeNull();
  });

  it("leaves a flagged or deleted state as it is, and marks nothing when the conflicts cannot be read", async () => {
    list([row({ state: "flagged", flaggers: 1 })], syncOf());
    expect(await screen.findByTestId("flag-badge")).toBeInTheDocument();
    expect(screen.queryByTestId("conflict-badge")).toBeNull();
    cleanup();
    list([row()], syncOf({ conflicts: vi.fn(async () => Promise.reject(new Error("no"))) }));
    expect(await screen.findByText("Active")).toBeInTheDocument();
    expect(screen.queryByTestId("conflict-badge")).toBeNull();
  });
});

describe("the conflict bar of a memory's page", () => {
  const page = (d: MemoryDetail, sync: SyncApi) => {
    const api = { get: vi.fn(async () => d), log: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] })) } as unknown as MemoriesApi;
    return render(<MemoryPage api={api} sync={sync} id={ID} me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />);
  };

  it("says a sync found a conflict, names the machine and goes to that conflict", async () => {
    page(detail(), syncOf());
    const bar = await screen.findByTestId("conflict-bar");
    expect(bar).toHaveTextContent("A sync found a conflict. The file on build-box and this memory both changed. Agents get the version here until you choose.");
    expect(within(bar).getByRole("link", { name: "Resolve the conflict" })).toHaveAttribute("href", hashOf({ view: "conflicts", id: CID }));
    expect(screen.getByTestId("conflict-badge")).toHaveTextContent("Conflict");
  });

  it("has no bar when the memory has no conflict, is deleted, or the conflicts cannot be read", async () => {
    page(detail(), syncOf({ conflicts: conflicts([]) }));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("conflict-bar")).toBeNull();
    cleanup();
    page(detail({ state: "trashed" }), syncOf());
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("conflict-bar")).toBeNull();
    cleanup();
    page(detail(), syncOf({ conflicts: vi.fn(async () => Promise.reject(new Error("no"))) }));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("conflict-bar")).toBeNull();
  });
});

describe("the order of the bars on a memory's page", () => {
  it("is Merged automatically, then Conflict, then the flag's bar, as the board orders them", async () => {
    const d = detail({ state: "flagged" } as never);
    const api = { get: vi.fn(async () => d), log: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] })) } as unknown as MemoriesApi;
    const sync = syncOf({ merges: vi.fn(async () => ({ ok: true as const, merges: [{ memoryId: ID, versionId: "v2", createdAt: NOW }] })) });
    render(<MemoryPage api={api} sync={sync} id={ID} me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />);
    const merged = await screen.findByTestId("merge-notice");
    const bar = await screen.findByTestId("conflict-bar");
    expect(merged.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
