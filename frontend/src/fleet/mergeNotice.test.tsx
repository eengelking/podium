// The notice of a memory a sync merged by itself (#1411, SPEC 13.5): two edits that merge cleanly can still disagree in meaning, so the memory carries a notice until its person looks at it, and the notice is about that
// version only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryPage } from "./MemoryPage";
import type { MemoriesApi, MemoryDetail, SyncApi } from "./respondApi";

afterEach(() => cleanup());

const ID = "11111111-1111-1111-1111-111111111111";
const NOW = 1_800_000_000_000;
const detail = (over: Partial<MemoryDetail["memory"]> = {}): MemoryDetail => ({
  ok: true,
  memory: {
    id: ID, kind: "personal", project: { id: 3, name: "podium" }, type: "feedback", state: "active", name: "Prefer tabs", description: "When editing", body: "Use tabs.", tags: [], pinned: false, version: "v2",
    createdAt: NOW - 5_000, updatedAt: NOW - 2_000, lastUsed: null, checkedAt: null, checkedByName: null, writtenByName: "worker", resources: [], references: [], weight: 1, ...over,
  },
  links: [], versions: [{ id: "v2", t: NOW - 2_000, authorKind: "agent", authorName: "worker", current: true }], votes: { mine: null, events: 0, uses: 0 }, adminReading: [], flags: 0, flagsToHide: 3,
});
const apiOf = (d: MemoryDetail) => ({ get: vi.fn(async () => d), log: vi.fn(async () => ({ ok: true, total: 0, page: 1, pageSize: 25, entries: [] })) }) as unknown as MemoriesApi;
const syncOf = (merges: { memoryId: string; versionId: string }[], over: Partial<Record<keyof SyncApi, unknown>> = {}) =>
  ({ merges: vi.fn(async () => ({ ok: true as const, merges: merges.map((m) => ({ ...m, createdAt: NOW })) })), mergeSeen: vi.fn(async () => ({ ok: true as const, cleared: true })), ...over }) as unknown as SyncApi;
const page = (api: MemoriesApi, sync: SyncApi) => render(<MemoryPage api={api} sync={sync} id={ID} me={4} projects={[]} rev={0} now={NOW} onGone={() => undefined} />);

describe("a memory a sync merged by itself", () => {
  it("says so while its current version is the merged one, and the person's look ends the notice", async () => {
    const sync = syncOf([{ memoryId: ID, versionId: "v2" }]);
    page(apiOf(detail()), sync);
    const notice = await screen.findByTestId("merge-notice");
    expect(notice).toHaveTextContent("Merged automatically.");
    expect(notice).toHaveTextContent("they can still disagree in meaning");
    fireEvent.click(screen.getByRole("button", { name: "I have looked at it" }));
    await waitFor(() => expect(sync.mergeSeen).toHaveBeenCalledWith(ID));
    await waitFor(() => expect(screen.queryByTestId("merge-notice")).toBeNull());
    expect(await screen.findByText("Noted. The notice is gone.")).toBeInTheDocument();
  });

  it("says nothing when the memory has moved on since, when it is not the person's own, when none was made, or when the notices cannot be read", async () => {
    page(apiOf(detail({ version: "v3" })), syncOf([{ memoryId: ID, versionId: "v2" }]));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("merge-notice")).toBeNull();
    cleanup();
    page(apiOf(detail({ kind: "project" })), syncOf([{ memoryId: ID, versionId: "v2" }]));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("merge-notice")).toBeNull();
    cleanup();
    page(apiOf(detail()), syncOf([]));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("merge-notice")).toBeNull();
    cleanup();
    page(apiOf(detail()), syncOf([], { merges: vi.fn(async () => Promise.reject(new Error("no"))) }));
    await screen.findByText("Prefer tabs");
    expect(screen.queryByTestId("merge-notice")).toBeNull();
  });
});
