// The sync of memory files in My memories (#1411, SPEC 13.5 and 13.8, mockup/podium-my-memories.html): Import (the first sync, approved before anything changes), Paused syncs, Conflicts beside their merge draft, and the menu's
// counts. The server's answers are written out, so each case reads what a person sees.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { ImportPage } from "./ImportPage";
import { ConflictsPage, PausedPage } from "./SyncPages";
import { hashOf, viewOf } from "./memoriesView";
import { RespondError, type SyncFolder, type ImportItem, type ImportUpload, type MemoriesApi, type SyncApi, type SyncConflictDetail, type SyncConflictParts, type SyncConflictRow, type SyncRecord } from "./respondApi";
import { dropNotice, resetNoticeBoard, useNotices, useStatusLine } from "./components/noticeStore";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ID1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const item = (pos: number, over: Partial<ImportItem> = {}): ImportItem => ({ pos, name: `file-${pos}.md`, memoryId: null, scan: null, approved: false, type: "feedback", title: `Title ${pos}`, description: `About ${pos}`, body: `Body of ${pos}.`, tags: [], write: false, origin: null, ...over });
const upload = (over: Partial<ImportUpload> = {}): ImportUpload => ({
  id: ID1, kind: "import", reporterKey: "key-1", machine: "dev-laptop", memoryMode: false, harness: "claude-code", folderId: "f1", createdAt: NOW - DAY, endsAt: NOW + 6 * DAY,
  items: [item(0), item(1), item(2, { scan: "aws-key" })], ...over,
});
const rec = (over: Partial<SyncRecord> = {}): SyncRecord => ({ type: "feedback", name: "Prefer tabs", description: "When editing", body: "one\ntwo\nthree", tags: [], resources: [], ...over });
const row = (over: Partial<SyncConflictRow> = {}): SyncConflictRow => ({ id: ID1, memoryId: ID2, name: "Prefer tabs", machine: "dev-laptop", harness: "claude-code", folderId: "f1", createdAt: NOW - DAY, ...over });
const PARTS: SyncConflictParts = { fields: [], tags: null, body: [{ kind: "same", lines: ["one"] }, { kind: "conflict", line: 1, base: ["two"], local: ["two!"], server: ["TWO"] }, { kind: "same", lines: ["three"] }] };
const detail = (over: Partial<SyncConflictDetail> = {}): SyncConflictDetail => ({
  conflict: row(), base: rec(), baseAt: NOW - 3 * DAY, server: rec({ body: "one\nTWO\nthree" }), local: rec({ body: "one\ntwo!\nthree" }), draft: rec({ body: "one\n<<<<<<< file\ntwo!\n=======\nTWO\n>>>>>>> server\nthree" }), clean: false, fields: ["body"], parts: PARTS, ...over,
});

function fakeApi(over: Partial<Record<keyof SyncApi, unknown>> = {}): SyncApi {
  return {
    imports: vi.fn(async () => ({ ok: true as const, uploads: [upload()] })),
    approve: vi.fn(async () => ({ ok: true as const, approved: 2 })),
    discard: vi.fn(async () => ({ ok: true as const })),
    folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [] })),
    tags: vi.fn(async () => ({ ok: true as const, tags: [] })),
    waiting: vi.fn(async () => ({ ok: true as const, uploads: [] })),
    setFolder: vi.fn(async () => ({ ok: true as const })),
    conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [row()] })),
    conflict: vi.fn(async () => ({ ok: true as const, ...detail() })),
    resolve: vi.fn(async () => ({ ok: true as const, resolution: "merged", memoryId: ID2, version: "v9" })),
    ...over,
  } as unknown as SyncApi;
}

beforeEach(() => {
  window.location.hash = "";
});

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

describe("the address of each view", () => {
  it("names Import, Paused syncs and Conflicts, with a conflict's own id", () => {
    expect(viewOf("#/me/memories/import")).toEqual({ view: "import" });
    expect(viewOf("#/me/memories/paused")).toEqual({ view: "paused" });
    expect(viewOf("#/me/memories/conflicts")).toEqual({ view: "conflicts" });
    expect(viewOf(`#/me/memories/conflicts/${ID1}`)).toEqual({ view: "conflicts", id: ID1 });
    expect(viewOf("#/me/memories/conflicts/not-an-id")).toEqual({ view: "conflicts" });
    for (const v of [{ view: "import" }, { view: "paused" }, { view: "conflicts" }, { view: "conflicts", id: ID1 }] as const) expect(viewOf(hashOf(v))).toEqual(v);
  });
});

/** A first sync's list as the board draws it: a file with a secret, one with tags, one that needs a tag, and two memories to write. Each case takes its own list id, because drafts are kept by list. */
let listNo = 0;
const board = (over: Partial<ImportUpload> = {}): ImportUpload => {
  listNo += 1;
  return upload({
    id: `${String(listNo).padStart(8, "0")}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`,
    items: [
      item(0, { name: "key.md", scan: "private key", body: "", description: "" }),
      item(1, { name: "tabs.md", title: "tabs", tags: ["web"] }),
      item(2, { name: "notes.md", title: "notes" }),
      item(3, { name: "labels", title: "labels", memoryId: ID2, write: true, origin: { by: "offer", name: "Priya", at: NOW - DAY } }),
      item(4, { name: "exports", title: "exports", memoryId: ID1, write: true, origin: { by: "agent", name: "main", at: NOW - DAY } }),
    ],
    ...over,
  });
};
const listing = (u: ImportUpload, over: Partial<Record<keyof SyncApi, unknown>> = {}) => fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [u] })), ...over });
const podium: SyncFolder = {
  reporterKey: "key-1", machine: "dev-laptop", harness: "claude-code", folderId: "f1", label: "The podium memory folder", files: 3, state: "first", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: null,
  index: { all: { files: 3, bytes: 3_700 }, pinned: { files: 1, bytes: 900 } }, relinkTo: [],
};
const show = async (api: SyncApi) => {
  render(<ImportPage api={api} rev={0} />);
  return screen.findByTestId("import-card");
};

describe("Import", () => {
  beforeEach(() => resetNoticeBoard());

  it("leads with what will happen and one action, and names the files that need a tag", async () => {
    const card = await show(listing(board(), { folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [podium] })) }));
    expect(screen.getByText("A folder's first sync. Nothing has happened yet: check the files, then apply it.")).toBeInTheDocument();
    const stats = within(card).getByRole("group", { name: "What this sync will do" });
    expect(within(stats).getByRole("button", { name: "1 file goes up to the brain" })).toBeInTheDocument();
    expect(within(stats).getByRole("button", { name: "2 memories are written to dev-laptop" })).toBeInTheDocument();
    expect(within(stats).getByRole("button", { name: "1 file stays: it holds a secret" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Upload 1 and write 2…" })).toBeEnabled();
    expect(within(card).getByTestId("import-need")).toHaveTextContent("1 file needs a tag before it can go up: notes.");
    await waitFor(() => expect(card).toHaveTextContent("From the podium memory folder on dev-laptop."));
    expect(card).toHaveTextContent("Index about 3.6 KB");
    expect(screen.getByRole("heading", { name: "1. Upload these files to the brain" })).toBeInTheDocument();
    expect(card).toHaveTextContent("Each becomes a memory in podium that your agents on every machine can find. Review a file to read or change it first. Each needs at least one tag.");
    expect(screen.getByRole("heading", { name: "2. Write these memories into the folder on dev-laptop" })).toBeInTheDocument();
    // A count and the bar jump to their section.
    fireEvent.click(within(card).getByRole("button", { name: "Show them" }));
    expect(screen.getByRole("heading", { name: "1. Upload these files to the brain" })).toHaveFocus();
    fireEvent.click(within(stats).getByRole("button", { name: "2 memories are written to dev-laptop" }));
    expect(screen.getByRole("heading", { name: "2. Write these memories into the folder on dev-laptop" })).toHaveFocus();
  });

  it("draws the files with their tags and a Review button, and the memories to write with why the brain has them", async () => {
    const card = await show(listing(board()));
    const files = within(card).getByRole("table", { name: "Files to upload from dev-laptop" });
    expect(within(files).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Upload", "File", "Type", "Tags", "Secret scan", "Review"]);
    expect(within(files).getByRole("button", { name: "Review key.md" })).toHaveTextContent("Why?");
    expect(within(files).getByRole("button", { name: "Review tabs.md" })).toHaveTextContent("Review");
    expect(within(files).getByRole("checkbox", { name: "Upload key.md" })).toBeDisabled();
    expect(files).toHaveTextContent("Stays on dev-laptop: holds a “private key”");
    expect(within(files).getByText("Needs a tag")).toBeInTheDocument();
    expect(within(files).getByRole("button", { name: "Add a tag for notes.md" })).toBeInTheDocument();
    expect(within(files).getByText("web")).toBeInTheDocument();
    const writes = within(card).getByRole("table", { name: "Memories to write on dev-laptop" });
    expect(writes).toHaveTextContent("labels.md");
    expect(writes).toHaveTextContent(/You saved it from an offer by Priya on \w{3} \d+\./);
    expect(writes).toHaveTextContent(/Your agent main wrote it on \w{3} \d+\./);
    expect(within(writes).getByRole("link", { name: "Open labels" })).toHaveAttribute("href", hashOf({ view: "memory", id: ID2 }));
    expect(card).not.toHaveTextContent("Showing 1 to");
  });

  it("words why the brain has a memory for each way it came", async () => {
    const write = (pos: number, by: "you" | "copy" | "review") => item(pos, { name: by, title: by, write: true, memoryId: ID2, origin: { by, name: "Ed", at: NOW - DAY } });
    const card = await show(listing(board({ items: [write(0, "you"), write(1, "copy"), write(2, "review"), item(3, { name: "gone", title: "gone", write: true })] })));
    expect(card).toHaveTextContent(/You wrote it on \w{3} \d+\./);
    expect(card).toHaveTextContent(/You copied it from another memory on \w{3} \d+\./);
    expect(card).toHaveTextContent(/You approved a change to it on \w{3} \d+\./);
  });

  it("counts a file once it has a tag, and applies exactly what is picked, with the changes, after asking", async () => {
    const u = board();
    const api = listing(u, { tags: vi.fn(async () => ({ ok: true as const, tags: [{ tag: "workflow", count: 2 }] })) });
    const card = await show(api);
    fireEvent.click(within(card).getByRole("button", { name: "Add a tag for notes.md" }));
    fireEvent.change(within(card).getByRole("combobox"), { target: { value: "workflow" } });
    fireEvent.keyDown(within(card).getByRole("combobox"), { key: "Enter" });
    fireEvent.click(within(card).getByRole("button", { name: "Save tags" }));
    expect(await within(card).findByRole("button", { name: "Upload 2 and write 2…" })).toBeInTheDocument();
    expect(within(card).queryByTestId("import-need")).toBeNull();
    fireEvent.click(within(card).getByRole("checkbox", { name: "Write exports" }));
    fireEvent.click(within(card).getByRole("button", { name: "Upload 2 and write 1…" }));
    const ask = screen.getByRole("alertdialog", { name: "Apply this sync?" });
    expect(ask).toHaveTextContent("dev-laptop uploads 2 files to the brain and writes 1 memory into its folder, at its next sync. Files you left out stay where they are.");
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(within(ask).getAllByRole("button").map((b) => b.textContent).slice(-2)).toEqual(["Upload 2 and write 1", "Cancel"]);
    fireEvent.click(within(ask).getByRole("button", { name: "Upload 2 and write 1" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(u.id, { positions: [1, 2, 3], edits: [{ pos: 2, tags: ["workflow"] }] }));
    expect(await screen.findByText("The import is applied. dev-laptop uploads and writes the files at its next sync.")).toBeInTheDocument();
  });

  it("picks all or none of the files, and offers nothing to apply when nothing is picked", async () => {
    const card = await show(listing(board({ items: [item(0, { tags: ["web"] }), item(1, { scan: "aws-key" })] })));
    fireEvent.click(within(card).getByRole("button", { name: "Select none" }));
    expect(within(card).getByRole("button", { name: "Upload 0 and write 0…" })).toBeDisabled();
    expect(card).toHaveTextContent("0 selected to upload.");
    fireEvent.click(within(card).getByRole("button", { name: "Select all" }));
    expect(card).toHaveTextContent("1 selected to upload.");
    fireEvent.click(within(card).getByRole("checkbox", { name: "Upload file-0.md" }));
    expect(card).toHaveTextContent("0 selected to upload.");
  });

  it("reviews a file: reads it, edits it, steps to the next and keeps the change", async () => {
    const u = board();
    const api = listing(u);
    const card = await show(api);
    fireEvent.click(within(card).getByRole("button", { name: "Review tabs.md" }));
    let win = screen.getByRole("dialog", { name: "tabs.md" });
    expect(win).toHaveTextContent("File 2 of 3 from dev-laptop");
    expect(win).toHaveTextContent("Body of 1.");
    expect(win).toHaveTextContent("of 10,000 characters");
    expect(within(win).getByRole("checkbox", { name: "Upload this file" })).toBeChecked();
    fireEvent.click(within(win).getByRole("button", { name: "Edit" }));
    expect(within(win).getByLabelText("Description")).toHaveFocus();
    expect(win).toHaveTextContent("The title is the file name.");
    expect(win).toHaveTextContent("What you change here is what is uploaded, and the next sync writes it back to the file.");
    fireEvent.change(within(win).getByLabelText("Description"), { target: { value: "Mine" } });
    fireEvent.change(within(win).getByLabelText("Type"), { target: { value: "user" } });
    fireEvent.change(within(win).getByLabelText("Text"), { target: { value: "New text" } });
    expect(win).toHaveTextContent("File 2 of 3 from dev-laptop. Edited by you");
    fireEvent.click(within(win).getByRole("button", { name: "Next file" }));
    win = screen.getByRole("dialog", { name: "notes.md" });
    expect(within(win).getByRole("button", { name: "Read" })).toHaveAttribute("aria-pressed", "true");
    expect(within(win).getByRole("button", { name: "Next file" })).toBeDisabled();
    fireEvent.click(within(win).getByRole("checkbox", { name: "Upload this file" }));
    fireEvent.click(within(win).getByRole("button", { name: "Back to the previous file" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "tabs.md" })).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(card).toHaveTextContent("Edited by you");
    fireEvent.click(within(card).getByRole("button", { name: "Upload 1 and write 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Upload 1 and write 2" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(u.id, { positions: [1, 3, 4], edits: [{ pos: 1, type: "user", description: "Mine", body: "New text" }] }));
  });

  it("counts a file longer than the default limit, which the server's limits allow, so that it is not left out unasked", async () => {
    const u = board({ items: [item(0, { tags: ["web"], body: "x".repeat(10_001) })] });
    const api = listing(u);
    const card = await show(api);
    fireEvent.click(within(card).getByRole("button", { name: "Upload 1 and write 0…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Upload 1 and write 0" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(u.id, { positions: [0] }));
  });

  it("shows a file with a secret only why it stays", async () => {
    const card = await show(listing(board()));
    fireEvent.click(within(card).getByRole("button", { name: "Review key.md" }));
    const win = screen.getByRole("dialog", { name: "key.md" });
    expect(win).toHaveTextContent("This file matches the secret pattern “private key”, so it is not uploaded and its text is not shown. Remove the secret from the file on dev-laptop, and the next sync checks it again.");
    expect(within(win).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(win).queryByRole("checkbox")).toBeNull();
    expect(within(win).getByRole("button", { name: "Back to the previous file" })).toBeDisabled();
  });

  it("for a machine in memory mode says the memories are made now, and what was not made", async () => {
    const api = listing(board({ memoryMode: true }), { approve: vi.fn(async () => ({ ok: true as const, approved: 1, made: 1, skipped: 2, duplicates: 1, notGlobal: 1 })) });
    const card = await show(api);
    expect(within(card).getByRole("button", { name: "Upload 1 and write 2…" })).toHaveAccessibleDescription("The memories are made now. You confirm first.");
    fireEvent.click(within(card).getByRole("button", { name: "Review tabs.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("What you change here is what is saved. Files on dev-laptop are not changed.");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    fireEvent.click(within(card).getByRole("button", { name: "Upload 1 and write 2…" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("1 file becomes a memory of yours now. Nothing on dev-laptop is changed.");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Upload 1 and write 2" }));
    expect(await screen.findByText("The import is applied. The files are memories of yours now.")).toBeInTheDocument();
  });

  it("says nothing is left to import for a list that was applied", async () => {
    render(<ImportPage api={listing(board({ items: [item(0, { approved: true })] }))} rev={0} />);
    expect(await screen.findByText("The import is applied. dev-laptop uploads and writes the files at its next sync.")).toBeInTheDocument();
  });

  it("throws a list away only after asking", async () => {
    const u = board();
    const api = listing(u);
    const card = await show(api);
    fireEvent.click(within(card).getByRole("button", { name: "Throw this list away…" }));
    const ask = screen.getByRole("alertdialog", { name: "Throw this list away?" });
    expect(ask).toHaveTextContent("The list is dropped now, not after 7 days. Nothing is uploaded, written or deleted, and the files stay in the folder on dev-laptop. The folder's next first sync makes a new list.");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.discard).not.toHaveBeenCalled();
    (api.imports as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, uploads: [] });
    fireEvent.click(within(card).getByRole("button", { name: "Throw this list away…" }));
    fireEvent.click(screen.getByRole("button", { name: "Throw it away" }));
    await waitFor(() => expect(api.discard).toHaveBeenCalledWith(u.id));
    expect(await screen.findByText("The list was thrown away. Nothing was uploaded or written. The folder's next first sync makes a new one.")).toBeInTheDocument();
  });

  it("says the refusal in the dialog and keeps it open when the server will not apply", async () => {
    const card = await show(listing(board(), { approve: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such upload", code: "not-found" }))) }));
    fireEvent.click(within(card).getByRole("button", { name: "Upload 1 and write 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Upload 1 and write 2" }));
    expect(await within(screen.getByRole("alertdialog")).findByRole("alert")).toHaveTextContent("No such upload");
  });

  it("pages a long list, and says there is nothing to import, and why it could not be read", async () => {
    const many = board({ items: Array.from({ length: 30 }, (_, i) => item(i)) });
    const { unmount } = render(<ImportPage api={listing(many)} rev={0} />);
    const card = await screen.findByTestId("import-card");
    expect(within(within(card).getByRole("table", { name: "Files to upload from dev-laptop" })).getAllByRole("row")).toHaveLength(26);
    expect(card).toHaveTextContent("Showing 1 to 25 of 30");
    unmount();
    const none = render(<ImportPage api={listing(upload({ kind: "pause" }))} rev={0} />);
    expect(await screen.findByText("When you turn Sync on for a folder in Settings > Memories, its first sync shows here before anything changes.")).toBeInTheDocument();
    none.unmount();
    render(<ImportPage api={fakeApi({ imports: vi.fn(async () => Promise.reject(new RespondError(403, { error: "the admin secret has no files of its own", code: "admin-read-needs-notice" }))) })} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the admin secret has no files of its own");
  });

  it("reads again when the stream's counter moves, and not before", async () => {
    const api = fakeApi();
    const { rerender } = render(<ImportPage api={api} rev={0} />);
    await screen.findByTestId("import-card");
    expect(api.imports).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 1100));
    rerender(<ImportPage api={api} rev={1} />);
    await waitFor(() => expect(api.imports).toHaveBeenCalledTimes(2));
  });
});

describe("what to write to the folder, in Import (#1411)", () => {
  const folderOf = (over: Partial<SyncFolder> = {}): SyncFolder => ({
    reporterKey: "key-1", machine: "dev-laptop", harness: "claude-code", folderId: "f1", label: "The podium memory folder", files: 3, state: "first", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: null,
    index: { all: { files: 3, bytes: 19_800 }, pinned: { files: 2, bytes: 900 } }, relinkTo: [], ...over,
  });
  it("shows Everything and Pinned only with the size of the index, and saves the choice for the folder the list is of", async () => {
    const api = fakeApi({ folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [folderOf(), folderOf({ folderId: "other", pinnedOnly: true })] })) });
    render(<ImportPage api={api} rev={0} />);
    const choice = await screen.findByTestId("write-choice");
    await waitFor(() => expect(choice).toHaveTextContent("Write to the folder"));
    expect(choice).toHaveTextContent("Index about 19.3 KB");
    expect(within(choice).getByRole("button", { name: "Everything", pressed: true })).toBeInTheDocument();
    fireEvent.click(within(choice).getByRole("button", { name: "Pinned only (2)" }));
    await waitFor(() => expect(api.setFolder).toHaveBeenCalledWith({ reporterKey: "key-1", harness: "claude-code", folderId: "f1" }, { pinnedOnly: true }));
    await waitFor(() => expect(api.folders).toHaveBeenCalledTimes(2));
    // The choice that is already made is not sent again.
    fireEvent.click(within(choice).getByRole("button", { name: "Everything" }));
    expect(api.setFolder).toHaveBeenCalledTimes(1);
  });

  it("shows the index of the pinned ones when that is what is written, says a refusal, and offers no choice for a folder it does not know", async () => {
    const api = fakeApi({
      folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [folderOf({ pinnedOnly: true })] })),
      setFolder: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such folder", code: "not-found" }))),
    });
    const { unmount } = render(<ImportPage api={api} rev={0} />);
    const choice = await screen.findByTestId("write-choice");
    await waitFor(() => expect(choice).toHaveTextContent("Index about 900 bytes"));
    fireEvent.click(within(choice).getByRole("button", { name: "Everything" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No such folder");
    unmount();
    render(<ImportPage api={fakeApi({ folders: vi.fn(async () => Promise.reject(new Error("no"))) })} rev={0} />);
    await screen.findByTestId("import-card");
    expect(screen.getByTestId("write-choice")).toHaveTextContent("From the Claude Code memory folder on dev-laptop.");
    expect(screen.queryByRole("group", { name: "Write to the folder" })).toBeNull();
  });
});

describe("Paused syncs", () => {
  const paused = upload({ kind: "pause", items: [item(0, { memoryId: ID2, title: "Prefer tabs", description: "When editing" }), item(1, { title: "Gone", description: "Another" })] });
  const api = (over: Partial<Record<keyof SyncApi, unknown>> = {}) => fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [paused, upload({ id: ID2 })] })), ...over });

  it("says which files are gone, links each memory and says nothing has changed", async () => {
    render(<PausedPage api={api()} rev={0} />);
    const card = await screen.findByTestId("paused-card");
    expect(within(card).getByRole("heading")).toHaveTextContent("dev-laptop: 2 memory files are missing");
    expect(card).toHaveTextContent("Nothing has changed yet, here or on any machine.");
    expect(within(card).getByRole("link", { name: "Prefer tabs" })).toHaveAttribute("href", hashOf({ view: "memory", id: ID2 }));
    expect(within(card).getByText("Gone")).toBeInTheDocument();
    expect(screen.queryAllByTestId("paused-card")).toHaveLength(1);
  });

  it("deletes them only on a yes after asking, which approves them all, and keeps them on a no, which throws the list away", async () => {
    const a = api();
    render(<PausedPage api={a} rev={0} />);
    await screen.findByTestId("paused-card");
    // Deleting is the dangerous answer, drawn as the design system draws it (btn bad, never an undefined class), on the page and in the question.
    expect(screen.getByRole("button", { name: "Yes, delete the 2 memories…" })).toHaveClass("btn", "bad");
    expect(screen.getByRole("button", { name: "No, keep the 2 memories…" })).not.toHaveClass("bad");
    expect(screen.getByRole("button", { name: "Yes, delete the 2 memories…" })).toHaveAccessibleDescription("They go to Recently deleted, where you can restore them for 30 days. Your other machines remove their copies at their next sync.");
    expect(screen.getByRole("button", { name: "No, keep the 2 memories…" })).toHaveAccessibleDescription("Nothing is deleted. dev-laptop writes the files back at its next sync. Choose this if the folder was moved, cleared or is a fresh checkout.");
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete the 2 memories…" }));
    expect(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete the 2 memories" })).toHaveClass("btn", "bad");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("They wait in Recently deleted, where you can restore them, until ");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(a.approve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete the 2 memories…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete the 2 memories" }));
    await waitFor(() => expect(a.approve).toHaveBeenCalledWith(ID1, { all: true }));
    await waitFor(() => expect(cardsSaid()).toEqual([expect.stringMatching(/^2 memories deleted\. They are in Recently deleted until .+\. \+action$/)]));
    fireEvent.click(screen.getByRole("button", { name: "No, keep the 2 memories…" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("dev-laptop writes the 2 files back at its next sync.");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Keep the 2 memories" }));
    await waitFor(() => expect(a.discard).toHaveBeenCalledWith(ID1));
    await waitFor(() => expect(cardsSaid()).toContain("Kept. dev-laptop writes the files back at its next sync."));
  });

  it("says when nothing is paused, and the words of a refusal", async () => {
    const none = render(<PausedPage api={fakeApi()} rev={0} />);
    expect(await screen.findByText("No paused syncs")).toBeInTheDocument();
    none.unmount();
    render(<PausedPage api={api({ imports: vi.fn(async () => Promise.reject(new Error("the server did not answer"))) })} rev={0} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the server did not answer");
  });

  it("shows a single memory in the singular and says a failed approval in the dialog", async () => {
    const one = upload({ kind: "pause", items: [item(0, { title: "Only one" })] });
    render(<PausedPage api={fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [one] })), approve: vi.fn(async () => Promise.reject(new Error("no"))) })} rev={0} />);
    const card = await screen.findByTestId("paused-card");
    expect(within(card).getByRole("heading")).toHaveTextContent("1 memory file is missing");
    expect(within(card).getByText("Only one")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete the 1 memory…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete the 1 memory" }));
    expect(await within(screen.getByRole("alertdialog")).findByRole("alert")).toHaveTextContent("no");
  });
});

/** The notices the corner holds right now, as the lower-right corner would draw them. */
function Corner() {
  const list = useNotices();
  const status = useStatusLine();
  return (
    <div data-testid="corner">
      <p data-testid="status">{status}</p>
      {list.map((n) => (
        <section key={n.key} aria-label={`Info: ${n.name}`}>
          {n.body}
          {n.actions}
        </section>
      ))}
    </div>
  );
}

describe("Conflicts", () => {
  afterEach(() => {
    [ID1, ID2].forEach((id) => dropNotice(`conflict-resolved-${id}`));
    resetNoticeBoard();
  });
  const open = async (api = fakeApi()) => {
    render(
      <>
        <ConflictsPage api={api} rev={0} selected={null} />
        <Corner />
      </>,
    );
    return { api, card: await screen.findByTestId("conflict") };
  };
  const step = (card: HTMLElement, name: RegExp | string) => within(card).getByRole("region", { name });

  it("says there are none", async () => {
    render(<ConflictsPage api={fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [] })) })} rev={0} selected={null} />);
    expect(await screen.findByText("No conflicts")).toBeInTheDocument();
  });

  it("draws the three steps with nothing chosen: each change says so, the result links back to it, and Save says why it waits", async () => {
    const { card } = await open();
    expect(card).toHaveTextContent("dev-laptop synced");
    expect(card).toHaveTextContent("since the version from");
    const one = step(card, /^1\. Choose what to keep in each change/);
    expect(one).toHaveTextContent("0 of 1 chosen");
    expect(one).toHaveTextContent("1 change touches the same lines on both sides.");
    const change = within(card).getByRole("region", { name: "Change 1 of 1: line 2" });
    expect(change).toHaveTextContent("Not chosen yet");
    expect(change).toHaveTextContent("Both sides rewrote this line. Words in green are what each side added.");
    expect(within(change).getByText("The file on dev-laptop")).toBeInTheDocument();
    expect(within(change).getByText("The server")).toBeInTheDocument();
    expect(within(change).getAllByRole("button", { name: "Keep this" })).toHaveLength(2);
    expect(within(change).getByRole("button", { name: "Keep both, the file's first" })).toHaveAttribute("aria-pressed", "false");
    expect(within(change).getByRole("button", { name: "Write it yourself" })).toHaveAttribute("aria-pressed", "false");
    // The words each side added are marked (a text node in an <ins>, never markup).
    expect([...change.querySelectorAll("ins.mm-wd")].map((n) => n.textContent)).toEqual(["two!", "TWO"]);
    expect(within(card).getByRole("button", { name: "Keep the server's for all" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Keep the file's for all" })).toBeInTheDocument();
    const result = within(card).getByRole("list", { name: "The result, line by line" });
    expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1one", "2Change 1 goes here. Choose it in step 1.", "3three"]);
    expect(card).not.toHaveTextContent("<<<<<<<");
    const save = within(card).getByRole("button", { name: "Save the result" });
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(card).toHaveTextContent("Choose 1 more change in step 1 first.");
    expect(within(card).queryByRole("button", { name: "Keep the file's" })).toBeNull();
  });

  it("sends a click on Save, or on the dashed line, to the first change that is not chosen, and saves nothing", async () => {
    const { api, card } = await open();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    expect(api.resolve).not.toHaveBeenCalled();
    expect(focus.mock.instances.some((el) => (el as HTMLElement).closest("#hunk-0"))).toBe(true);
    fireEvent.click(within(card).getByRole("link", { name: "Change 1 goes here. Choose it in step 1." }));
    expect(window.location.hash).toBe("");
    focus.mockRestore();
  });

  it("follows each choice: the badge, the pressed button, the counter, the result line and Save, and saves one new version with the Info notice", async () => {
    const { api, card } = await open();
    const change = within(card).getByRole("region", { name: "Change 1 of 1: line 2" });
    fireEvent.click(within(change).getAllByRole("button", { name: "Keep this" })[0]!);
    expect(change).toHaveTextContent("Keeping the file's");
    expect(within(change).getByRole("button", { name: "Keeping this" })).toHaveAttribute("aria-pressed", "true");
    expect(card).toHaveTextContent("1 of 1 chosen");
    const result = within(card).getByRole("list", { name: "The result, line by line" });
    expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["1one", "2Change 1two!", "3three"]);
    expect(card).toHaveTextContent("Saving makes a new version from both sides.");
    const save = within(card).getByRole("button", { name: "Save the result" });
    expect(save).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(save);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ name: "Prefer tabs", body: "one\ntwo!\nthree" }) }));
    await waitFor(() => expect(api.conflicts).toHaveBeenCalledTimes(2));
    const notice = await screen.findByLabelText("Info: Conflict resolved");
    expect(notice).toHaveTextContent("Conflict resolved. Saved as a new version. dev-laptop gets it at its next sync.");
    expect(within(notice).getByRole("link", { name: "Open the memory" })).toHaveAttribute("href", hashOf({ view: "memory", id: ID2 }));
  });

  it("keeps the server's, both with the file's first, or the person's own text, and a marker left in their text stops the save", async () => {
    const { api, card } = await open();
    const change = within(card).getByRole("region", { name: "Change 1 of 1: line 2" });
    const save = within(card).getByRole("button", { name: "Save the result" });
    fireEvent.click(within(change).getAllByRole("button", { name: "Keep this" })[1]!);
    expect(change).toHaveTextContent("Keeping the server's");
    fireEvent.click(within(change).getByRole("button", { name: "Keep both, the file's first" }));
    expect(change).toHaveTextContent("Keeping both");
    expect(within(change).getAllByRole("button", { name: "Keep this" })).toHaveLength(2);
    expect(change.querySelectorAll(".mm-picked")).toHaveLength(2);
    fireEvent.click(save);
    await waitFor(() => expect(api.resolve).toHaveBeenLastCalledWith(ID1, { content: expect.objectContaining({ body: "one\ntwo!\nTWO\nthree" }) }));
    fireEvent.click(within(change).getByRole("button", { name: "Write it yourself" }));
    expect(change).toHaveTextContent("Your own text");
    const own = within(change).getByLabelText("Your text for line 2");
    expect(own).toHaveValue("TWO");
    fireEvent.change(own, { target: { value: "<<<<<<< x" } });
    expect(card).toHaveTextContent("Remove the markers");
    expect(save).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(save);
    expect(api.resolve).toHaveBeenCalledTimes(1);
    fireEvent.change(own, { target: { value: "my own words" } });
    fireEvent.click(save);
    await waitFor(() => expect(api.resolve).toHaveBeenLastCalledWith(ID1, { content: expect.objectContaining({ body: "one\nmy own words\nthree" }) }));
  });

  it("the Keep for all buttons choose every change and do not save", async () => {
    const parts: SyncConflictParts = { fields: [], tags: null, body: [{ kind: "conflict", line: 0, base: ["a"], local: ["A file"], server: ["A server"] }, { kind: "same", lines: ["mid"] }, { kind: "conflict", line: 2, base: ["c"], local: ["C file"], server: ["C server"] }] };
    const { api, card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts }) })) }));
    expect(card).toHaveTextContent("2 changes touch the same lines on both sides.");
    expect(card).toHaveTextContent("Choose 2 more changes in step 1 first.");
    fireEvent.click(within(card).getByRole("button", { name: "Keep the server's for all" }));
    expect(card).toHaveTextContent("2 of 2 chosen");
    expect(card.querySelectorAll(".badge.ok")).toHaveLength(2);
    expect(card).toHaveTextContent("Keeping the server's");
    expect(api.resolve).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole("button", { name: "Keep the file's for all" }));
    expect(card).toHaveTextContent("Keeping the file's");
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ body: "A file\nmid\nC file" }) }));
  });

  it("marks what the merge settled by itself, and says how many and on which side in the help line", async () => {
    const parts = (side: "local" | "server" | "both", more = false): SyncConflictParts => ({ fields: [], tags: null, body: [{ kind: "auto", line: 0, side, lines: ["AUTO"] }, { kind: "conflict", line: 1, base: ["b"], local: ["f"], server: ["s"] }, ...(more ? [{ kind: "auto" as const, line: 4, side: "local" as const, lines: ["X"] }] : [])] });
    const { card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts: parts("server") }) })) }));
    expect(card).toHaveTextContent("1 more change, on line 1, touched only the server's side, so it was merged by itself.");
    const result = within(card).getByRole("list", { name: "The result, line by line" });
    expect(within(result).getAllByRole("listitem")[0]).toHaveTextContent("1Merged by itselfAUTO");
    cleanup();
    for (const [side, words] of [["local", "touched only the file's side"], ["both", "was the same on both sides"]] as const) {
      const again = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts: parts(side) }) })) }));
      expect(again.card).toHaveTextContent(words);
      cleanup();
    }
    const many = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts: parts("server", true) }) })) }));
    expect(many.card).toHaveTextContent("2 more changes, on lines 1, 5, touched only one side, so they were merged by itself.");
  });

  it("swaps the lines for one textarea when the whole result is edited, takes the choices back, and never saves a marker", async () => {
    const { api, card } = await open();
    const change = within(card).getByRole("region", { name: "Change 1 of 1: line 2" });
    fireEvent.click(within(change).getAllByRole("button", { name: "Keep this" })[1]!);
    fireEvent.click(within(card).getByRole("button", { name: "Edit the whole result" }));
    const whole = within(card).getByLabelText("The whole result");
    expect(whole).toHaveValue("one\nTWO\nthree");
    expect(card).toHaveTextContent("You are writing the result by hand, so the choices in step 1 no longer apply.");
    expect(within(card).queryByRole("list", { name: "The result, line by line" })).toBeNull();
    expect(whole).toHaveFocus();
    fireEvent.change(whole, { target: { value: "one\n=======\nthree" } });
    expect(card).toHaveTextContent("Remove the markers");
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    expect(api.resolve).not.toHaveBeenCalled();
    fireEvent.change(whole, { target: { value: "one\nby hand\nthree" } });
    fireEvent.click(within(card).getByRole("button", { name: "Back to change by change" }));
    expect(within(card).getByRole("list", { name: "The result, line by line" })).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Edit the whole result" }));
    fireEvent.change(within(card).getByLabelText("The whole result"), { target: { value: "one\nby hand\nthree" } });
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ body: "one\nby hand\nthree" }) }));
  });

  it("announces each choice, and pressing a choice again takes it back", async () => {
    const { card } = await open();
    const change = within(card).getByRole("region", { name: "Change 1 of 1: line 2" });
    const save = within(card).getByRole("button", { name: "Save the result" });
    fireEvent.click(within(change).getAllByRole("button", { name: "Keep this" })[0]!);
    await waitFor(() => expect(within(card).getByTestId("conflict-live")).toHaveTextContent("Change 1: chosen. The result is updated."));
    expect(screen.getByTestId("status")).toBeEmptyDOMElement();
    expect(save).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(within(change).getByRole("button", { name: "Keeping this" }));
    await waitFor(() => expect(within(card).getByTestId("conflict-live")).toHaveTextContent("Change 1: not chosen."));
    expect(screen.getByTestId("status")).toBeEmptyDOMElement();
    expect(change).toHaveTextContent("Not chosen yet");
    expect(card).toHaveTextContent("0 of 1 chosen");
    expect(save).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(within(change).getByRole("button", { name: "Keep both, the file's first" }));
    fireEvent.click(within(change).getByRole("button", { name: "Keep both, the file's first" }));
    expect(change).toHaveTextContent("Not chosen yet");
    fireEvent.click(within(change).getByRole("button", { name: "Write it yourself" }));
    fireEvent.click(within(change).getByRole("button", { name: "Write it yourself" }));
    expect(change).toHaveTextContent("Not chosen yet");
    fireEvent.click(within(card).getByRole("button", { name: "Keep the file's for all" }));
    await waitFor(() => expect(within(card).getByTestId("conflict-live")).toHaveTextContent("1 change: chosen. The result is updated."));
    expect(screen.getByTestId("status")).toBeEmptyDOMElement();
  });

  it("keeps the board's sentence for a line, and says what fits for a field", async () => {
    const parts: SyncConflictParts = { fields: [{ field: "name", base: "T", local: "F", server: "S" }], tags: null, body: [{ kind: "conflict", line: 0, base: ["a"], local: ["b"], server: ["c"] }] };
    const { card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts }) })) }));
    expect(within(document.getElementById("hunk-0")!).getByText(/Both sides changed the title\. Words in green/)).toBeInTheDocument();
    expect(within(document.getElementById("hunk-1")!).getByText(/Both sides rewrote this line\. Words in green/)).toBeInTheDocument();
    expect(card).toBeInTheDocument();
  });

  it("pages the table of conflicts above 25 rows, and shows no pager at 25 or fewer", async () => {
    const many = Array.from({ length: 30 }, (_, i) => row({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `Memory ${i}` }));
    const api = fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: many })) });
    render(<ConflictsPage api={api} rev={0} selected={null} />);
    await screen.findByTestId("conflict");
    expect(screen.getByText("Showing 1 to 25 of 30")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /^Resolve Memory/ })).toHaveLength(24);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByText("Showing 26 to 30 of 30")).toBeInTheDocument();
    expect(await screen.findByText("(open below)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Rows per page"), { target: { value: "50" } });
    expect(screen.getByText("Showing 1 to 30 of 30")).toBeInTheDocument();
    cleanup();
    render(<ConflictsPage api={fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: many.slice(0, 25) })) })} rev={0} selected={null} />);
    await screen.findByTestId("conflict");
    expect(screen.queryByText(/^Showing/)).toBeNull();
  });

  it("starts the whole result with a change not chosen yet as an empty line", async () => {
    const { card } = await open();
    fireEvent.click(within(card).getByRole("button", { name: "Edit the whole result" }));
    expect(within(card).getByLabelText("The whole result")).toHaveValue("one\n\nthree");
  });

  it("makes a change of each field that differs, and of the tags, when the version both were made from is gone", async () => {
    const parts: SyncConflictParts = {
      fields: [
        { field: "name", base: null, local: "File title", server: "Server title" },
        { field: "description", base: null, local: "File says", server: "Server says" },
        { field: "type", base: null, local: "user", server: "project" },
      ],
      tags: { local: ["a", "b"], server: ["b", "c"] },
      body: [{ kind: "conflict", line: 0, base: [], local: ["file text"], server: ["server text"] }],
    };
    const { api, card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ base: null, baseAt: null, parts, server: rec({ name: "Server title" }) }) })) }));
    expect(card).toHaveTextContent("since the version both were made from");
    expect(card).toHaveTextContent("5 changes touch the same lines on both sides.");
    for (const [i, where] of ["title", "description", "type", "tags", "line 1"].entries()) expect(within(card).getByRole("heading", { name: `Change ${i + 1} of 5: ${where}` })).toBeInTheDocument();
    const panel = (i: number) => document.getElementById(`hunk-${i}`) as HTMLElement;
    // The title: keep the file's. The description: both, the file's first. The type: written by hand. The tags: both. The text: the server's.
    fireEvent.click(within(panel(0)).getAllByRole("button", { name: "Keep this" })[0]!);
    expect(within(panel(0)).queryByRole("button", { name: "Keep both, the file's first" })).toBeNull();
    fireEvent.click(within(panel(1)).getByRole("button", { name: "Keep both, the file's first" }));
    fireEvent.click(within(panel(2)).getByRole("button", { name: "Write it yourself" }));
    fireEvent.change(within(panel(2)).getByLabelText("Your text for the type"), { target: { value: "reference" } });
    fireEvent.click(within(panel(3)).getByRole("button", { name: "Keep both, the file's first" }));
    fireEvent.click(within(panel(4)).getAllByRole("button", { name: "Keep this" })[1]!);
    const result = within(card).getByRole("list", { name: "The result, line by line" });
    expect(within(result).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Change 1Title: File title", "Change 2Description: File says Server says", "Change 3Type: reference", "Change 4Tags: a, b, c", "1Change 5server text"]);
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ name: "File title", description: "File says Server says", type: "reference", tags: ["a", "b", "c"], body: "server text" }) }));
  });

  it("writes a title and the tags by hand, and shows an unchosen field as a dashed line", async () => {
    const parts: SyncConflictParts = { fields: [{ field: "name", base: "T", local: "F", server: "S" }], tags: { local: [], server: ["x"] }, body: [{ kind: "same", lines: ["same"] }] };
    const { api, card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ parts }) })) }));
    expect(within(card).getAllByRole("link", { name: /goes here\. Choose it in step 1\./ })).toHaveLength(2);
    expect(within(card).getAllByText("none").length).toBeGreaterThan(0);
    fireEvent.click(within(document.getElementById("hunk-0")!).getByRole("button", { name: "Write it yourself" }));
    fireEvent.change(within(card).getByLabelText("Your text for the title"), { target: { value: "My title" } });
    fireEvent.click(within(document.getElementById("hunk-1")!).getByRole("button", { name: "Write it yourself" }));
    fireEvent.change(within(card).getByLabelText("Your text for the tags"), { target: { value: " one, two,, one " } });
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ name: "My title", tags: ["one", "two"], body: "same" }) }));
  });

  it("a conflict with no change to choose can be saved at once", async () => {
    const { api, card } = await open(fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ clean: true, fields: [], parts: { fields: [], tags: null, body: [{ kind: "same", lines: ["one"] }] } }) })) }));
    expect(card).toHaveTextContent("0 changes touch the same lines on both sides.");
    expect(card).toHaveTextContent("0 of 0 chosen");
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalled());
  });

  it("lists several in a table above the open one, links the others, and reads the list again after a save", async () => {
    const second = row({ id: ID2, name: "Second", machine: "build-box" });
    const api = fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [row(), second] })) });
    render(<ConflictsPage api={api} rev={0} selected={ID2} />);
    const card = await screen.findByTestId("conflict");
    expect(api.conflict).toHaveBeenCalledWith(ID2);
    const table = screen.getByRole("table", { name: "Conflicts" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Memory", "Where", "Found", "Open"]);
    expect(screen.getByRole("link", { name: "Resolve Prefer tabs" })).toHaveAttribute("href", hashOf({ view: "conflicts", id: ID1 }));
    expect(screen.queryByRole("link", { name: "Resolve Second" })).toBeNull();
    expect(screen.getByText("(open below)")).toBeInTheDocument();
    fireEvent.click(within(card).getByRole("button", { name: "Keep the server's for all" }));
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    await waitFor(() => expect(api.conflicts).toHaveBeenCalledTimes(2));
  });

  it("says a refusal and does not claim a save", async () => {
    const { card } = await open(fakeApi({ resolve: vi.fn(async () => Promise.reject(new RespondError(422, { error: "Nothing was saved: the text looks like it holds a secret (aws-key).", code: "secret-found" }))) }));
    fireEvent.click(within(card).getByRole("button", { name: "Keep the server's for all" }));
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("looks like it holds a secret");
    expect(screen.queryByLabelText("Info: Conflict resolved")).toBeNull();
  });

  it("says why a conflict or its list could not be read", async () => {
    const gone = render(<ConflictsPage api={fakeApi({ conflict: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such conflict", code: "not-found" }))) })} rev={0} selected={null} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("No such conflict");
    gone.unmount();
    render(<ConflictsPage api={fakeApi({ conflicts: vi.fn(async () => Promise.reject(new Error("the server did not answer"))) })} rev={0} selected={null} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the server did not answer");
  });
});

describe("the menu of My memories", () => {
  const me = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false } as const;
  const overview = { ok: true as const, projects: [], global: 0, trash: 0 };
  const memories = { overview: vi.fn(async () => overview) } as unknown as MemoriesApi;
  const access = { record: vi.fn() } as never;

  it("counts what waits under Needs you, and opens each page", async () => {
    const api = fakeApi({
      // The counts are made from the list with no text (`waiting`); `imports` is the pages' own list.
      waiting: vi.fn(async () => ({ ok: true as const, uploads: ([[ID1, "import"], [ID2, "import"], ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", "pause"]] as const).map(([id, kind]) => ({ id, kind, reporterKey: "key-1", harness: "claude-code", folderId: "f1", applied: false })) })),
      imports: vi.fn(async () => ({ ok: true as const, uploads: [upload(), upload({ id: ID2 }), upload({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", kind: "pause" })] })),
      conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [row()] })),
    });
    window.location.hash = hashOf({ view: "import" });
    render(<MyMemoriesPage me={me} brainOn api={memories} sync={api} access={access} rev={0} accessRev={0} now={NOW} />);
    const nav = await screen.findByRole("navigation", { name: "My memories" });
    const group = within(nav).getByRole("group", { name: "Needs you" });
    await waitFor(() => expect(within(group).getByRole("link", { name: /^Import/ })).toHaveTextContent("2"));
    expect(within(group).getByRole("link", { name: /^Conflicts/ })).toHaveTextContent("1");
    expect(within(group).getByRole("link", { name: /^Paused syncs/ })).toHaveTextContent("1");
    expect(within(group).getByRole("link", { name: /^Import/ })).toHaveAttribute("aria-current", "page");
    expect(await screen.findAllByTestId("import-card")).toHaveLength(2);
    window.location.hash = hashOf({ view: "paused" });
    expect(await screen.findByTestId("paused-card")).toBeInTheDocument();
    window.location.hash = hashOf({ view: "conflicts" });
    expect(await screen.findByTestId("conflict")).toBeInTheDocument();
  });
});

describe("an Admin and the admin secret", () => {
  it("are refused by the server with its own words, which the page shows and never fills in with another person's list", async () => {
    const api = fakeApi({ conflicts: vi.fn(async () => Promise.reject(new RespondError(403, { error: "the admin secret has no files or conflicts of its own", code: "admin-read-needs-notice" }))) });
    render(<ConflictsPage api={api} rev={0} selected={null} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the admin secret has no files or conflicts of its own");
  });
});
