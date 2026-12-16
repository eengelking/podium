// The sync of memory files in My memories (#1411, SPEC 13.5 and 13.8, mockup/podium-my-memories.html): Import (the first sync, approved before anything changes), Paused syncs, Conflicts beside their merge draft, and the menu's
// counts. The server's answers are written out, so each case reads what a person sees.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MyMemoriesPage } from "./MyMemories";
import { ConflictsPage, ImportPage, PausedPage } from "./SyncPages";
import { hashOf, viewOf } from "./memoriesView";
import { RespondError, type SyncFolder, type ImportItem, type ImportUpload, type MemoriesApi, type SyncApi, type SyncConflictDetail, type SyncConflictRow, type SyncRecord } from "./respondApi";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const ID1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ID2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const item = (pos: number, over: Partial<ImportItem> = {}): ImportItem => ({ pos, name: `file-${pos}.md`, memoryId: null, scan: null, approved: false, type: "feedback", title: `Title ${pos}`, description: `About ${pos}`, bytes: 120, tags: [], ...over });
const upload = (over: Partial<ImportUpload> = {}): ImportUpload => ({
  id: ID1, kind: "import", reporterKey: "key-1", machine: "dev-laptop", memoryMode: false, harness: "claude-code", folderId: "f1", createdAt: NOW - DAY, endsAt: NOW + 6 * DAY,
  items: [item(0), item(1), item(2, { scan: "aws-key" })], ...over,
});
const rec = (over: Partial<SyncRecord> = {}): SyncRecord => ({ type: "feedback", name: "Prefer tabs", description: "When editing", body: "one\ntwo\nthree", tags: [], resources: [], ...over });
const row = (over: Partial<SyncConflictRow> = {}): SyncConflictRow => ({ id: ID1, memoryId: ID2, name: "Prefer tabs", machine: "dev-laptop", harness: "claude-code", folderId: "f1", createdAt: NOW - DAY, ...over });
const detail = (over: Partial<SyncConflictDetail> = {}): SyncConflictDetail => ({
  conflict: row(), base: rec(), server: rec({ body: "one\nTWO\nthree" }), local: rec({ body: "one\ntwo!\nthree" }), draft: rec({ body: "one\n<<<<<<< file\ntwo!\n=======\nTWO\n>>>>>>> server\nthree" }), clean: false, fields: ["body"], ...over,
});

function fakeApi(over: Partial<Record<keyof SyncApi, unknown>> = {}): SyncApi {
  return {
    imports: vi.fn(async () => ({ ok: true as const, uploads: [upload()] })),
    approve: vi.fn(async () => ({ ok: true as const, approved: 2 })),
    discard: vi.fn(async () => ({ ok: true as const })),
    folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [] })),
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
afterEach(() => cleanup());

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

describe("Import", () => {
  it("lists each file of a first sync with its name, type, size and scan, and says nothing has happened yet", async () => {
    render(<ImportPage api={fakeApi()} rev={0} now={NOW} />);
    const card = await screen.findByTestId("import-card");
    expect(screen.getByRole("heading", { name: "From the Claude Code memory folder on dev-laptop" })).toBeInTheDocument();
    expect(card).toHaveTextContent("thrown away in 6 days");
    expect(card).toHaveTextContent("Nothing is written to dev-laptop by approving");
    expect(within(card).getAllByRole("row")).toHaveLength(4);
    expect(within(card).getByText("file-0.md")).toBeInTheDocument();
    expect(within(card).getByText("About 0")).toBeInTheDocument();
    // A file that holds a secret says the pattern, never the text, cannot be picked and shows no description.
    expect(within(card).getByText("Stays on dev-laptop: holds a “aws-key”")).toBeInTheDocument();
    expect(within(card).getByRole("checkbox", { name: "Upload file-2.md" })).toBeDisabled();
    expect(within(card).queryByText("About 2")).toBeNull();
    expect(within(card).getByRole("checkbox", { name: "Upload file-0.md" })).toBeChecked();
    expect(card).toHaveTextContent("2 selected to upload.");
  });

  it("approves what is picked only after asking, with Cancel the safe button, and sends all when every waiting file is picked", async () => {
    const api = fakeApi();
    render(<ImportPage api={api} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    fireEvent.click(screen.getByRole("checkbox", { name: "Upload file-1.md" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve 1…" }));
    const ask = screen.getByRole("alertdialog");
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(ask).toHaveTextContent("dev-laptop uploads it at its next sync");
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(api.approve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Approve 1…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.approve).toHaveBeenCalledWith(ID1, { positions: [0] }));
    expect(await screen.findByText(/Approved 1 file\. dev-laptop uploads them at its next sync\./)).toBeInTheDocument();
    // Select all then approve sends all, and none disables the button.
    fireEvent.click(screen.getByRole("button", { name: "Select none" }));
    expect(screen.getByRole("button", { name: "Approve 0…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Approve 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.approve).toHaveBeenLastCalledWith(ID1, { all: true }));
  });

  it("says that approving makes the memories at once for a machine in memory mode, where no sync runs", async () => {
    const api = fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [upload({ memoryMode: true })] })) });
    render(<ImportPage api={api} rev={0} now={NOW} />);
    const card = await screen.findByTestId("import-card");
    expect(card).toHaveTextContent("Approving makes the memories at once. Nothing is written to dev-laptop, and its files stay where they are.");
    fireEvent.click(screen.getByRole("button", { name: "Approve 2…" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Each becomes a memory of yours now.");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/They are memories of yours now\./)).toBeInTheDocument();
  });

  it("says how many files already were a memory of the person's, so that no second copy was made", async () => {
    const api = fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [upload({ memoryMode: true })] })), approve: vi.fn(async () => ({ ok: true as const, approved: 2, made: 1, skipped: 1, duplicates: 1 })) });
    render(<ImportPage api={api} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    fireEvent.click(screen.getByRole("button", { name: "Approve 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByTestId("import-said")).toHaveTextContent("1 file was already a memory of yours, so no second copy was made.");
  });

  it("says why a file was left out of a memory-mode import when the folder has no project", async () => {
    const api = fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [upload({ memoryMode: true })] })), approve: vi.fn(async () => ({ ok: true as const, approved: 2, made: 1, skipped: 1, duplicates: 0, notGlobal: 1 })) });
    render(<ImportPage api={api} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    fireEvent.click(screen.getByRole("button", { name: "Approve 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByTestId("import-said")).toHaveTextContent("1 file was left out: a Global memory must be of type user or feedback, and this folder has no project.");
  });

  it("shows a file already approved as Approved, and throws a list away only after asking", async () => {
    const api = fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [upload({ items: [item(0, { approved: true }), item(1)] })] })) });
    render(<ImportPage api={api} rev={0} now={NOW} />);
    const card = await screen.findByTestId("import-card");
    expect(within(card).getByText("Approved")).toBeInTheDocument();
    expect(within(card).getByRole("checkbox", { name: "Upload file-0.md" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Throw this list away…" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Its next sync makes the list again and asks you again.");
    fireEvent.click(screen.getByRole("button", { name: "Throw it away" }));
    await waitFor(() => expect(api.discard).toHaveBeenCalledWith(ID1));
    expect(await screen.findByText("The list was thrown away.")).toBeInTheDocument();
  });

  it("says the refusal in the dialog and keeps it open when the server will not approve", async () => {
    const api = fakeApi({ approve: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such upload", code: "not-found" }))) });
    render(<ImportPage api={api} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    fireEvent.click(screen.getByRole("button", { name: "Approve 2…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Approve" }));
    expect(await within(screen.getByRole("alertdialog")).findByRole("alert")).toHaveTextContent("No such upload");
  });

  it("pages a long list, and says there is nothing to import, and why it could not be read", async () => {
    const many = upload({ items: Array.from({ length: 30 }, (_, i) => item(i)) });
    const { unmount } = render(<ImportPage api={fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [many] })) })} rev={0} now={NOW} />);
    const card = await screen.findByTestId("import-card");
    expect(within(card).getAllByRole("row")).toHaveLength(26);
    expect(card).toHaveTextContent("Showing 1 to 25 of 30");
    unmount();
    const none = render(<ImportPage api={fakeApi({ imports: vi.fn(async () => ({ ok: true as const, uploads: [upload({ kind: "pause" })] })) })} rev={0} now={NOW} />);
    expect(await screen.findByText("Nothing to import")).toBeInTheDocument();
    none.unmount();
    render(<ImportPage api={fakeApi({ imports: vi.fn(async () => Promise.reject(new RespondError(403, { error: "the admin secret has no files of its own", code: "admin-read-needs-notice" }))) })} rev={0} now={NOW} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the admin secret has no files of its own");
  });

  it("reads again when the stream's counter moves, and not before", async () => {
    const api = fakeApi();
    const { rerender } = render(<ImportPage api={api} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    expect(api.imports).toHaveBeenCalledTimes(1);
    await new Promise((r) => setTimeout(r, 1100));
    rerender(<ImportPage api={api} rev={1} now={NOW} />);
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
    render(<ImportPage api={api} rev={0} now={NOW} />);
    const choice = await screen.findByTestId("write-choice");
    expect(choice).toHaveTextContent("Write to the folder");
    expect(choice).toHaveTextContent("Index about 19.3 KB");
    expect(within(choice).getByRole("button", { name: "Everything", pressed: true })).toBeInTheDocument();
    fireEvent.click(within(choice).getByRole("button", { name: "Pinned only (2)" }));
    await waitFor(() => expect(api.setFolder).toHaveBeenCalledWith({ reporterKey: "key-1", harness: "claude-code", folderId: "f1" }, { pinnedOnly: true }));
    await waitFor(() => expect(api.folders).toHaveBeenCalledTimes(2));
    // The choice that is already made is not sent again.
    fireEvent.click(within(choice).getByRole("button", { name: "Everything" }));
    expect(api.setFolder).toHaveBeenCalledTimes(1);
  });

  it("shows the index of the pinned ones when that is what is written, says a refusal, and draws nothing for a folder it does not know", async () => {
    const api = fakeApi({
      folders: vi.fn(async () => ({ ok: true as const, projects: [], folders: [folderOf({ pinnedOnly: true })] })),
      setFolder: vi.fn(async () => Promise.reject(new RespondError(404, { error: "No such folder", code: "not-found" }))),
    });
    const { unmount } = render(<ImportPage api={api} rev={0} now={NOW} />);
    const choice = await screen.findByTestId("write-choice");
    expect(choice).toHaveTextContent("Index about 900 bytes");
    fireEvent.click(within(choice).getByRole("button", { name: "Everything" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No such folder");
    unmount();
    render(<ImportPage api={fakeApi({ folders: vi.fn(async () => Promise.reject(new Error("no"))) })} rev={0} now={NOW} />);
    await screen.findByTestId("import-card");
    expect(screen.queryByTestId("write-choice")).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete the 2 memories…" }));
    expect(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete them" })).toHaveClass("btn", "bad");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("restore them for 30 days");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(a.approve).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Yes, delete the 2 memories…" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete them" }));
    await waitFor(() => expect(a.approve).toHaveBeenCalledWith(ID1, { all: true }));
    fireEvent.click(screen.getByRole("button", { name: "No, keep the 2 memories…" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("dev-laptop writes the files back at its next sync");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Keep them" }));
    await waitFor(() => expect(a.discard).toHaveBeenCalledWith(ID1));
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
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete them" }));
    expect(await within(screen.getByRole("alertdialog")).findByRole("alert")).toHaveTextContent("no");
  });
});

describe("Conflicts", () => {
  it("says there are none", async () => {
    render(<ConflictsPage api={fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [] })) })} rev={0} selected={null} />);
    expect(await screen.findByText("No conflicts")).toBeInTheDocument();
  });

  it("shows both sides with what differs and the merge draft with its markers, and does not save while a marker is left", async () => {
    const api = fakeApi();
    render(<ConflictsPage api={api} rev={0} selected={null} />);
    const card = await screen.findByTestId("conflict");
    expect(card).toHaveTextContent("dev-laptop synced");
    expect(within(card).getByText("The file on dev-laptop")).toBeInTheDocument();
    expect(within(card).getByText("The server")).toBeInTheDocument();
    expect(card).toHaveTextContent("Both sides changed body.");
    expect(card.querySelectorAll(".badge.soon")).toHaveLength(2);
    // Text is drawn as text.
    expect(within(card).getByLabelText("Text")).toHaveValue(detail().draft.body);
    const save = within(card).getByRole("button", { name: "Save the result" });
    expect(save).toBeDisabled();
    expect(card).toHaveTextContent("Remove the markers");
    fireEvent.change(within(card).getByLabelText("Text"), { target: { value: "one\nTWO and two!\nthree" } });
    expect(save).toBeEnabled();
    fireEvent.change(within(card).getByLabelText("Title"), { target: { value: "Prefer tabs, always" } });
    fireEvent.change(within(card).getByLabelText("Description"), { target: { value: "Whenever editing" } });
    fireEvent.change(within(card).getByLabelText("Type"), { target: { value: "user" } });
    fireEvent.click(save);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, { content: expect.objectContaining({ name: "Prefer tabs, always", description: "Whenever editing", type: "user", body: "one\nTWO and two!\nthree" }) }));
    expect(await screen.findByText(/Saved\. The memory has a new version made from both sides\./)).toBeInTheDocument();
  });

  it("keeps either side as it is, and shows a clean merge as one with nothing to remove", async () => {
    const api = fakeApi({ conflict: vi.fn(async () => ({ ok: true as const, ...detail({ clean: true, fields: [], draft: rec({ body: "ONE\ntwo\nTHREE" }) }) })) });
    render(<ConflictsPage api={api} rev={0} selected={null} />);
    const card = await screen.findByTestId("conflict");
    expect(card).toHaveTextContent("The changes do not touch the same lines");
    expect(within(card).getByRole("button", { name: "Save the result" })).toBeEnabled();
    fireEvent.click(within(card).getByRole("button", { name: "Keep the file's" }));
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(ID1, "local"));
    fireEvent.click(within(card).getByRole("button", { name: "Keep the server's" }));
    await waitFor(() => expect(api.resolve).toHaveBeenLastCalledWith(ID1, "server"));
  });

  it("lists several, opens the one named in the address and links the others, and reads the list again after a save", async () => {
    const second = row({ id: ID2, name: "Second", machine: "build-box" });
    const api = fakeApi({ conflicts: vi.fn(async () => ({ ok: true as const, conflicts: [row(), second] })) });
    render(<ConflictsPage api={api} rev={0} selected={ID2} />);
    await screen.findByTestId("conflict");
    expect(api.conflict).toHaveBeenCalledWith(ID2);
    expect(screen.getByRole("link", { name: "Resolve Prefer tabs" })).toHaveAttribute("href", hashOf({ view: "conflicts", id: ID1 }));
    expect(screen.queryByRole("link", { name: "Resolve Second" })).toBeNull();
    expect(screen.getByText("(open below)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep the server's" }));
    await waitFor(() => expect(api.conflicts).toHaveBeenCalledTimes(2));
  });

  it("says a refusal and does not claim a save", async () => {
    const api = fakeApi({ resolve: vi.fn(async () => Promise.reject(new RespondError(422, { error: "Nothing was saved: the text looks like it holds a secret (aws-key).", code: "secret-found" }))) });
    render(<ConflictsPage api={api} rev={0} selected={null} />);
    const card = await screen.findByTestId("conflict");
    fireEvent.change(within(card).getByLabelText("Text"), { target: { value: "clean" } });
    fireEvent.click(within(card).getByRole("button", { name: "Save the result" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent("looks like it holds a secret");
    expect(screen.queryByText(/Saved\./)).toBeNull();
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
