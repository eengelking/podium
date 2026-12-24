// The Folders tab of a machine's Memories window (#1411, SPEC 13.5 and 13.8, mockup/podium-my-reporters-brain.html "foldersTab"): each memory folder with its project, Include Global memories, what to write to it and where it
// stands, and re-linking a folder that moved. The server's answers are written out, so each case reads what a person sees.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { FolderList, useEscape } from "./BrainFolders";
import { RespondError, type BrainReporter, type SyncApi, type SyncFolder } from "./respondApi";


/** The titles and words of the lower-right cards an action raised, as one line each (#1683). */
const cardsSaid = (): string[] => {
  const hook = renderHook(() => useNotices());
  const found = hook.result.current.map((n) => {
    const { container, unmount } = render(<p>{n.body}</p>);
    const words = container.textContent!.trim();
    unmount();
    return `${words}${n.actions ? " +action" : ""}`;
  });
  hook.unmount();
  return found;
};
afterEach(() => {
  cleanup();
  resetNoticeBoard();
});

const NOW = 1_800_000_000_000;
const r: BrainReporter = { key: "k1", machine: "laptop", os: "macOS", version: "1.8.0", option: "memory", mode: "sync", on: true, access: "readwrite", syncDirection: "both", importAsked: false, effective: "sync", canWrite: true, outbox: 0, status: null, state: "reporting", lastSeenAt: 0 };
const folder = (over: Partial<SyncFolder> = {}): SyncFolder => ({
  reporterKey: "k1", machine: "laptop", harness: "claude-code", folderId: "f1", label: "The podium memory folder", files: 12, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: NOW - 600_000,
  index: { all: { files: 12, bytes: 19_800 }, pinned: { files: 2, bytes: 1_600 } }, relinkTo: [], ...over,
});
const PROJECTS = [{ id: 3, name: "podium" }, { id: 5, name: "garden-api" }];

function fake(rows: SyncFolder[], over: Partial<Record<keyof SyncApi, unknown>> = {}) {
  return {
    folders: vi.fn(async () => ({ ok: true as const, folders: rows, projects: PROJECTS })),
    setFolder: vi.fn(async () => ({ ok: true as const })),
    relink: vi.fn(async () => ({ ok: true as const, folderId: "f2" })),
    ...over,
  } as unknown as SyncApi;
}
function Tab({ api, escape }: { api: SyncApi; escape?: { current: (() => boolean) | null } }) {
  const own = useEscape();
  return <FolderList r={r} api={api} rev={0} escape={escape ?? own} />;
}

describe("the folders of a machine", () => {
  it("lists each folder with its project, Include Global, what is written and its state, the ones that need the person first", async () => {
    const rows = [
      folder({ folderId: "ok", label: "The ok folder" }),
      folder({ folderId: "moved", label: "A folder that moved", state: "moved", relinkTo: [{ folderId: "f2", label: "recipe-box-new", files: 21 }] }),
      folder({ folderId: "none", label: "No project here", state: "noproject", projectId: null, projectName: null }),
      folder({ folderId: "first", label: "The first folder", state: "first" }),
      folder({ folderId: "paused", label: "The paused folder", state: "paused" }),
      folder({ folderId: "never", label: "Never synced", lastSynced: null }),
    ];
    render(<Tab api={fake(rows)} />);
    const table = await screen.findByTestId("folders");
    const names = within(table).getAllByRole("row").slice(1).map((x) => within(x).getAllByRole("cell")[0]!.textContent);
    expect(names).toEqual(["A folder that moved", "The first folder", "The paused folder", "No project here", "Never synced", "The ok folder"]);
    const row = (name: string) => within(table).getByText(name).closest("tr")!;
    expect(row("The ok folder")).toHaveTextContent("Up to date");
    expect(row("The ok folder")).toHaveTextContent("Synced");
    expect(row("Never synced")).toHaveTextContent("Not synced yet.");
    expect(row("The first folder")).toHaveTextContent("First sync waits for you");
    expect(within(row("The first folder")).getByRole("link", { name: "Open Import" })).toHaveAttribute("href", "#/me/memories/import");
    expect(within(row("The paused folder")).getByRole("link", { name: "Open Paused syncs" })).toHaveAttribute("href", "#/me/memories/paused");
    expect(row("No project here")).toHaveTextContent("It does not sync until you name one.");
    expect(row("A folder that moved")).toHaveTextContent("Not found where it was");
    // What is before a first sync is said in words, with the size of the index each choice makes.
    const note = screen.getByTestId("first-sync-note");
    expect(note).toHaveTextContent("Before the first sync of the first folder");
    expect(note).toHaveTextContent("What is written there may be loaded by the harness into every session.");
    expect(note).toHaveTextContent("Everything: 19.3 KB of index. Pinned only: 1.6 KB of index.");
    expect(row("The ok folder")).toHaveTextContent("Index: 19.3 KB.");
    // A folder that moved is left as it is until it is re-linked.
    expect(within(row("A folder that moved")).getByRole("combobox")).toBeDisabled();
    expect(within(row("A folder that moved")).getByRole("switch")).toBeDisabled();
  });

  it("sets the project, Include Global and what to write, each saved at once and said", async () => {
    const api = fake([folder()]);
    render(<Tab api={api} />);
    const table = await screen.findByTestId("folders");
    const ref = { reporterKey: "k1", harness: "claude-code", folderId: "f1" };
    fireEvent.change(within(table).getByRole("combobox", { name: "Project for The podium memory folder" }), { target: { value: "5" } });
    await waitFor(() => expect(api.setFolder).toHaveBeenCalledWith(ref, { projectId: 5 }));
    expect(await screen.findByText("The folder maps to garden-api from its next sync.")).toBeInTheDocument();
    expect(cardsSaid()).toContain("Folder updated. It maps to garden-api from its next sync.");
    fireEvent.change(within(table).getByRole("combobox", { name: "Project for The podium memory folder" }), { target: { value: "" } });
    await waitFor(() => expect(api.setFolder).toHaveBeenLastCalledWith(ref, { projectId: null }));
    expect(await screen.findByText("The folder has no project, so it does not sync.")).toBeInTheDocument();
    expect(cardsSaid()).toContain("Folder updated. It maps to no project from its next sync.");
    fireEvent.click(within(table).getByRole("switch", { name: "Include Global memories in The podium memory folder" }));
    await waitFor(() => expect(api.setFolder).toHaveBeenLastCalledWith(ref, { includeGlobal: true }));
    expect(await screen.findByText("Your Global memories are written there too, at the next sync.")).toBeInTheDocument();
    expect(cardsSaid()).toContain("Folder updated. Your Global memories are written into this folder too, at its next sync.");
    fireEvent.click(within(table).getByRole("button", { name: "Pinned only" }));
    await waitFor(() => expect(api.setFolder).toHaveBeenLastCalledWith(ref, { pinnedOnly: true }));
    expect(await screen.findByText("Pinned memories only are written at the next sync.")).toBeInTheDocument();
    expect(api.folders).toHaveBeenCalledTimes(5);
  });

  it("says the words of turning Include Global and Pinned only off, and does not send a choice that is already made", async () => {
    const api = fake([folder({ includeGlobal: true, pinnedOnly: true })]);
    render(<Tab api={api} />);
    const table = await screen.findByTestId("folders");
    expect(within(table).getByRole("button", { name: "Pinned only", pressed: true })).toBeInTheDocument();
    expect(within(table).getByText("Index: 1.6 KB.")).toBeInTheDocument();
    fireEvent.click(within(table).getByRole("button", { name: "Pinned only" }));
    expect(api.setFolder).not.toHaveBeenCalled();
    fireEvent.click(within(table).getByRole("switch"));
    expect(await screen.findByText("Your Global memories stop being written there. Files already there stay.")).toBeInTheDocument();
    expect(cardsSaid()).toContain("Folder updated. Your Global memories stop being written here. Files already there stay.");
    fireEvent.click(within(table).getByRole("button", { name: "Everything" }));
    expect(await screen.findByText("Everything is written at the next sync.")).toBeInTheDocument();
  });

  it("asks before it re-links a folder that moved, offers the folders that are there now, and answers Esc and Cancel with no change", async () => {
    const rows = [folder({ state: "moved", relinkTo: [{ folderId: "f2", label: "recipe-box-new", files: 21 }, { folderId: "f3", label: "recipe-box-docs", files: 1 }] })];
    const api = fake(rows);
    const escape: { current: (() => boolean) | null } = { current: null };
    render(<Tab api={api} escape={escape} />);
    fireEvent.click(await screen.findByRole("button", { name: "Re-link…" }));
    const ask = screen.getByTestId("relink-ask");
    expect(ask).toHaveTextContent("The sync no longer finds this folder where it was, so it deletes nothing and waits.");
    expect(within(ask).getByRole("option", { name: "recipe-box-docs (1 file)" })).toBeInTheDocument();
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Esc answers the question first, and says it did.
    expect(escape.current!()).toBe(true);
    await waitFor(() => expect(screen.queryByTestId("relink-ask")).toBeNull());
    expect(escape.current!()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Re-link…" }));
    fireEvent.click(within(screen.getByTestId("relink-ask")).getByRole("button", { name: "Cancel" }));
    expect(api.relink).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Re-link…" }));
    fireEvent.change(screen.getByLabelText("The folder now"), { target: { value: "f3" } });
    fireEvent.click(within(screen.getByTestId("relink-ask")).getByRole("button", { name: "Re-link" }));
    await waitFor(() => expect(api.relink).toHaveBeenCalledWith({ reporterKey: "k1", harness: "claude-code", folderId: "f1" }, "f3"));
    expect(await screen.findByText("Folder re-linked. Its next sync compares it with the brain as before.")).toBeInTheDocument();
    expect(cardsSaid()).toContain("Folder re-linked. Its next sync compares the folder with the brain as before.");
    expect(screen.queryByTestId("relink-ask")).toBeNull();
  });

  it("says when no other folder is there yet, and keeps Re-link off", async () => {
    render(<Tab api={fake([folder({ state: "moved" })])} />);
    fireEvent.click(await screen.findByRole("button", { name: "Re-link…" }));
    expect(screen.getByTestId("relink-ask")).toHaveTextContent("No other folder of this machine is there yet.");
    expect(within(screen.getByTestId("relink-ask")).getByRole("button", { name: "Re-link" })).toBeDisabled();
  });

  it("says the server's refusal and keeps what was there, for a change and for a re-link", async () => {
    const api = fake([folder({ state: "moved", relinkTo: [{ folderId: "f2", label: "new", files: 1 }] })], {
      setFolder: vi.fn(async () => Promise.reject(new RespondError(403, { error: "You are not a member of that project.", code: "not-a-member" }))),
      relink: vi.fn(async () => Promise.reject(new RespondError(400, { error: "That folder syncs already, so it cannot take over another", code: "invalid" }))),
    });
    render(<Tab api={api} />);
    await screen.findByTestId("folders");
    fireEvent.click(screen.getByRole("button", { name: "Re-link…" }));
    fireEvent.click(within(screen.getByTestId("relink-ask")).getByRole("button", { name: "Re-link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not re-link the folder: That folder syncs already, so it cannot take over another. Nothing changed.");
    cleanup();
    const other = fake([folder()], { setFolder: vi.fn(async () => Promise.reject(new RespondError(403, { error: "You are not a member of that project.", code: "not-a-member" }))) });
    render(<Tab api={other} />);
    fireEvent.click(await screen.findByRole("switch"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: You are not a member of that project. Nothing changed.");
  });

  it("says there are no folders yet, why one could not be read, and pages a long list", async () => {
    const none = render(<Tab api={fake([])} />);
    expect(await screen.findByText("No folders yet")).toBeInTheDocument();
    none.unmount();
    const bad = render(<Tab api={fake([], { folders: vi.fn(async () => Promise.reject(new RespondError(403, { error: "the admin secret has no folders", code: "admin-read-needs-notice" }))) })} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the admin secret has no folders");
    bad.unmount();
    const many = Array.from({ length: 30 }, (_, i) => folder({ folderId: `f${i}`, label: `Folder ${String(i).padStart(2, "0")}` }));
    render(<Tab api={fake(many)} />);
    const table = await screen.findByTestId("folders");
    expect(within(table).getAllByRole("row")).toHaveLength(26);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(screen.getByTestId("folders")).getAllByRole("row")).toHaveLength(6);
  });

  it("shows only this machine's folders", async () => {
    render(<Tab api={fake([folder({ label: "Mine" }), folder({ reporterKey: "k2", folderId: "g1", label: "Another machine's" })])} />);
    const table = await screen.findByTestId("folders");
    expect(within(table).getByText("Mine")).toBeInTheDocument();
    expect(within(table).queryByText("Another machine's")).toBeNull();
  });
});
