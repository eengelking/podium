// Settings > Memories of My memories (#1689, mockup/podium-align-my-memories.html sections 28 and 29): the two tables with the notes under a switch, the states the board draws (memory mode, off everywhere, Admin off, long lists),
// what each switch asks before it happens, and re-linking a folder that moved. The server's answers are written out, and the changes go to them, so each case reads what a person sees.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import { MyMemoriesPage } from "./MyMemories";
import { questionFor, SettingsMemoriesPage } from "./SettingsMemories";
import { RespondError, type BrainAccess, type BrainReporter, type BrainSwitchesApi, type MemoriesApi, type SyncApi, type SyncFolder } from "./respondApi";

const NOW = 1_800_000_000_000;
const rep = (machine: string, over: Partial<BrainReporter> = {}): BrainReporter => ({
  key: `key-${machine}`, machine, os: "macOS", version: "1.8.0", option: "memory", mode: "sync", on: true, access: "readwrite", syncDirection: "both", importAsked: false, effective: "sync", canWrite: true, outbox: 0, status: null, state: "reporting", lastSeenAt: NOW, ...over,
});
const MACHINES = [rep("dev-laptop"), rep("build-box"), rep("build-pi", { option: "sync", access: "read", syncDirection: "off" })];
const folder = (folderId: string, machine: string, over: Partial<SyncFolder> = {}): SyncFolder => ({
  reporterKey: `key-${machine}`, machine, harness: "claude-code", folderId, label: `The ${folderId} folder`, files: 3, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: NOW - 600_000,
  index: { all: { files: 1, bytes: 10 }, pinned: { files: 0, bytes: 0 } }, relinkTo: [], ...over,
});
const FOLDERS = [
  folder("first", "dev-laptop", { state: "first" }),
  folder("paused", "build-box", { state: "paused", lastSynced: NOW - 3 * 3_600_000 }),
  folder("ok", "build-box", { includeGlobal: true, pinnedOnly: true, lastSynced: null }),
  folder("moved", "dev-laptop", { label: "A folder that moved", state: "moved", projectId: null, projectName: null, lastSynced: null, relinkTo: [{ folderId: "old", label: "The podium-old folder", files: 14 }, { folderId: "docs", label: "The podium-docs folder", files: 1 }] }),
];
const PROJECTS = [{ id: 3, name: "podium" }, { id: 5, name: "garden-api" }];
const SESSIONS = [{ harness: "claude-code", machine: { id: "key-dev-laptop" } }, { harness: "opencode", machine: { id: "key-build-pi" } }];

function fakes({ machines = MACHINES, folders = FOLDERS, on = true, sync: syncOver = {}, api: apiOver = {} }: { machines?: BrainReporter[]; folders?: SyncFolder[]; on?: boolean; sync?: Record<string, unknown>; api?: Record<string, unknown> } = {}) {
  let data: BrainAccess = { on, indexing: false, serverTime: NOW, reporters: machines.map((m) => ({ ...m })), projects: [], agents: [], others: [] };
  const patch = (key: string, to: Partial<BrainReporter>) => {
    data = { ...data, reporters: data.reporters.map((r) => (r.key === key ? { ...r, ...to } : r)) };
  };
  const api = {
    access: vi.fn(async () => data),
    setMode: vi.fn(async (key: string, mode: "sync" | "memory") => patch(key, { mode, on: true })),
    setOn: vi.fn(async (key: string, to: boolean) => patch(key, { on: to })),
    setAccess: vi.fn(async (key: string, access: "read" | "readwrite") => patch(key, { access, on: true })),
    setSyncDirection: vi.fn(async (key: string, syncDirection: "off" | "pull" | "both") => patch(key, { syncDirection })),
    ...apiOver,
  };
  const sync = {
    folders: vi.fn(async () => ({ ok: true as const, folders, projects: PROJECTS })),
    setFolder: vi.fn(async () => ({ ok: true as const })),
    relink: vi.fn(async () => ({ ok: true as const, folderId: "old" })),
    ...syncOver,
  };
  return { api: api as unknown as BrainSwitchesApi & typeof api, sync: sync as unknown as SyncApi & typeof sync };
}

function show(f = fakes(), sessions = SESSIONS) {
  const ui = (rev: number) => <SettingsMemoriesPage api={f.api} sync={f.sync} brainOn rev={rev} sessions={sessions} now={NOW} />;
  const view = render(ui(0));
  return { ...f, rerender: (rev: number) => view.rerender(ui(rev)), container: view.container };
}

const machines = () => screen.findByTestId("settings-machines");
const row = async (machine: string) => (await machines()).querySelector(`b[title="key-${machine}"]`)!.closest("tr")! as HTMLElement;
const sw = async (machine: string, group: RegExp) => within(await row(machine)).getByRole("group", { name: group });
const BRAIN = /^Brain on/;
const MODE = /^Mode on/;
const SYNC = /^Sync its memory folders/;
const press = (group: HTMLElement, name: string) => fireEvent.click(within(group).getByRole("button", { name }));
const pressed = (group: HTMLElement) => within(group).queryByRole("button", { pressed: true })?.textContent ?? "";
const folderRow = async (name: string) => within(await screen.findByTestId("settings-folders")).getByText(name).closest("tr")!;

/** The words of the lower-right cards raised. */
const cards = (): string[] => {
  const hook = renderHook(() => useNotices());
  const found = hook.result.current.map((n) => {
    const { container, unmount } = render(<p>{n.body}</p>);
    const words = container.textContent!.trim();
    unmount();
    return words;
  });
  hook.unmount();
  return found;
};

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  resetNoticeBoard();
});

describe("Settings > Memories", () => {
  it("draws the page in the board's words: each machine's switches, the note under a switch, and when it last synced", async () => {
    show();
    expect(screen.getByRole("heading", { level: 1, name: "Memories" })).toBeInTheDocument();
    expect(screen.getByText(/These are the same switches as in My reporters: change one here or there\./)).toBeInTheDocument();
    const table = await machines();
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Machine", "Brain", "Mode", "Sync its memory folders", "Last synced"]);
    expect(pressed(await sw("dev-laptop", BRAIN))).toBe("Read and write");
    expect(pressed(await sw("dev-laptop", MODE))).toBe("Sync");
    expect(pressed(await sw("dev-laptop", SYNC))).toBe("Both ways");
    await waitFor(async () => expect((await row("dev-laptop")).lastElementChild).toHaveTextContent("10 minutes ago"));
    expect((await row("build-box")).lastElementChild).toHaveTextContent("3 hours ago");
    expect((await row("build-pi")).lastElementChild).toHaveTextContent("Not syncing");
    expect(await row("build-pi")).toHaveTextContent("Memory is not allowed there.");
    expect(await row("build-pi")).toHaveTextContent("OpenCode has no memory folder.");
    expect(within(await sw("build-pi", MODE)).getByRole("button", { name: "Memory" })).toBeDisabled();
    expect(within(await sw("build-pi", SYNC)).getByRole("button", { name: "Pull" })).toBeDisabled();
    expect(screen.getByText(/^Read: agents find and use memories but cannot save new ones\./)).toBeInTheDocument();
    for (const name of ["Your machines", "Memory folders", "When syncing happens", "Safety limits"]) expect(screen.getByRole("heading", { level: 2, name })).toBeInTheDocument();
    expect(screen.getByText("This is how sync works. It is not a setting.")).toBeInTheDocument();
    expect(screen.getByText("A sync that would go past one stops and asks you in Paused syncs.")).toBeInTheDocument();
    expect(screen.getByText("More than 3 memories in one sync, or more than 10 in a day from one machine")).toBeInTheDocument();
    expect(screen.getByText("More than 20 files written or removed in one sync")).toBeInTheDocument();
    expect(screen.queryByText("The brain is off on all your machines")).toBeNull();
  });

  it.each([
    ["no session is known", []],
    ["only a Claude Code session is live", [{ harness: "claude-code", machine: { id: "key-oc-box" } }]],
  ])("takes the harness from the reporter itself when %s, so an OpenCode machine has no folder sync (#1740)", async (_when, sessions) => {
    show(fakes({ machines: [rep("oc-box", { harness: "opencode", syncDirection: "off" })] }), sessions);
    expect(await row("oc-box")).toHaveTextContent("OpenCode has no memory folder.");
    expect(within(await sw("oc-box", SYNC)).getByRole("button", { name: "Pull" })).toBeDisabled();
    expect(within(await sw("oc-box", SYNC)).getByRole("button", { name: "Both ways" })).toBeDisabled();
  });

  it("offers folder sync to a Claude Code reporter although an OpenCode session is live on its machine (#1740)", async () => {
    show(fakes({ machines: [rep("cc-box", { harness: "claude-code" })] }), [{ harness: "opencode", machine: { id: "key-cc-box" } }]);
    expect(within(await sw("cc-box", SYNC)).getByRole("button", { name: "Pull" })).toBeEnabled();
    expect(await row("cc-box")).not.toHaveTextContent("OpenCode has no memory folder.");
  });

  it("says why a switch is locked: the machine does not allow it, has not said, is off, or has synced nothing yet", async () => {
    show(fakes({ machines: [rep("a", { option: "off" }), rep("b", { on: false }), rep("c", { option: null }), rep("d")], folders: [] }));
    expect(await row("a")).toHaveTextContent("This machine does not allow the brain. Its brain option is off.");
    expect(within(await sw("a", BRAIN)).getByRole("button", { name: "Read" })).toBeDisabled();
    expect(within(await sw("a", MODE)).getByRole("button", { name: "Sync" })).toBeDisabled();
    expect(await row("b")).toHaveTextContent("Turn Brain on first.");
    expect(pressed(await sw("b", BRAIN))).toBe("Off");
    expect(pressed(await sw("b", MODE))).toBe("");
    expect(pressed(await sw("b", SYNC))).toBe("Off");
    expect(await row("c")).toHaveTextContent("This machine has not said what it allows yet.");
    await waitFor(async () => expect((await row("d")).lastElementChild).toHaveTextContent("never"));
  });

  it("stops the sync of a machine in Memory mode, with the reason, and its folders are not listed", async () => {
    show(fakes({ machines: [rep("dev-laptop", { mode: "memory" }), rep("build-box")] }));
    expect(await row("dev-laptop")).toHaveTextContent("Memory mode does not sync.");
    expect(pressed(await sw("dev-laptop", SYNC))).toBe("Off");
    expect((await row("dev-laptop")).lastElementChild).toHaveTextContent("Not syncing");
    const table = await screen.findByTestId("settings-folders");
    expect(table).toHaveTextContent("on build-box");
    expect(table).not.toHaveTextContent("on dev-laptop");
  });

  it("introduces the brain above the table while it is off on every machine, with no folder section", async () => {
    show(fakes({ machines: [rep("dev-laptop", { on: false })] }));
    expect(await screen.findByRole("heading", { name: "The brain is off on all your machines" })).toBeInTheDocument();
    expect(screen.getByText(/syncing a memory folder is a separate switch whose first sync you check before anything changes/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Memory folders" })).toBeNull();
  });

  it("locks every switch and says Waiting for your Admin while the Admin has the brain off", async () => {
    show(fakes({ on: false }));
    expect(await screen.findByText("Your Admin has not turned the brain on for this server.")).toBeInTheDocument();
    const table = await machines();
    for (const b of within(table).getAllByRole("button")) expect(b).toBeDisabled();
    expect(within(table).getAllByText("Waiting for your Admin.")).toHaveLength(3);
    const ok = await folderRow("The ok folder");
    expect(within(ok).getByRole("switch")).toBeDisabled();
    expect(within(ok).getByRole("combobox")).toBeDisabled();
    expect(within(ok).getByRole("button", { name: "Everything" })).toBeDisabled();
    expect(within(await folderRow("A folder that moved")).getByRole("button", { name: "Re-link…" })).toBeEnabled();
  });

  it("lists each folder that syncs with its machine, project, switches and state", async () => {
    show();
    const table = await screen.findByTestId("settings-folders");
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Folder", "Project", "Include Global", "Write to it", "State"]);
    expect(within(await folderRow("The first folder")).getByRole("link", { name: "Open Import" })).toHaveAttribute("href", "#/me/memories/import");
    expect(within(await folderRow("The paused folder")).getByRole("link", { name: "Open Paused syncs" })).toHaveAttribute("href", "#/me/memories/paused");
    const ok = await folderRow("The ok folder");
    expect(ok).toHaveTextContent("on build-box");
    expect(ok.lastElementChild).toHaveTextContent(/^Up to date$/);
    expect(within(ok).getByRole("switch", { name: "Include Global memories in this folder" })).toHaveAttribute("aria-checked", "true");
    expect(within(ok).getByRole("button", { name: "Pinned only" })).toHaveAttribute("aria-pressed", "true");
    expect(within(ok).getByRole("combobox", { name: "Project for this folder" })).toHaveValue("podium");
    const moved = await folderRow("A folder that moved");
    expect(moved).toHaveTextContent("Not found where it was");
    expect(within(moved).getByRole("switch")).toBeDisabled();
    expect(within(moved).getByRole("combobox")).toBeDisabled();
    expect(within(moved).getByRole("combobox")).toHaveAttribute("placeholder", "Not set");
    expect(within(moved).getByRole("tooltip", { hidden: true })).toHaveTextContent("Tell the sync where the folder is now, so it does not treat its files as new.");
    expect(screen.getByText(/^Include Global writes your Global memories into this folder too\./)).toBeInTheDocument();
  });

  it("saves a folder's project, Include Global and what is written, with the board's card", async () => {
    const { sync } = show();
    const paused = await folderRow("The paused folder");
    const at = { reporterKey: "key-build-box", harness: "claude-code", folderId: "paused" };
    const box = within(paused).getByRole("combobox");
    fireEvent.click(box);
    fireEvent.click(within(paused).getByRole("option", { name: "garden-api" }));
    await waitFor(() => expect(sync.setFolder).toHaveBeenLastCalledWith(at, { projectId: 5 }));
    fireEvent.click(box);
    fireEvent.click(within(paused).getByRole("option", { name: "Not set" }));
    await waitFor(() => expect(sync.setFolder).toHaveBeenLastCalledWith(at, { projectId: null }));
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(within(paused).getAllByText("No project matches “zzz”.").length).toBeGreaterThan(0);
    fireEvent.blur(box);
    fireEvent.click(within(paused).getByRole("switch"));
    await waitFor(() => expect(sync.setFolder).toHaveBeenLastCalledWith(at, { includeGlobal: true }));
    fireEvent.click(within(paused).getByRole("button", { name: "Pinned only" }));
    await waitFor(() => expect(sync.setFolder).toHaveBeenLastCalledWith(at, { pinnedOnly: true }));
    const ok = await folderRow("The ok folder");
    fireEvent.click(within(ok).getByRole("switch"));
    fireEvent.click(within(ok).getByRole("button", { name: "Everything" }));
    await waitFor(() => expect(sync.setFolder).toHaveBeenCalledTimes(6));
    expect(cards().join(" ")).toContain("Your Global memories stop being written here. Files already there stay.");
  });

  it("says when a folder change could not be saved", async () => {
    show(fakes({ sync: { setFolder: vi.fn(async () => Promise.reject(new RespondError(403, { error: "Not a member." }))) } }));
    fireEvent.click(within(await folderRow("The ok folder")).getByRole("switch"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: Not a member. Nothing changed.");
  });
});

describe("what a switch asks", () => {
  const dialog = () => screen.getByRole("dialog");
  const yes = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));

  it("says what Read allows before it happens, and Cancel changes nothing and gives the focus back", async () => {
    const { api } = show(fakes({ machines: [rep("dev-laptop", { on: false })] }));
    press(await sw("dev-laptop", BRAIN), "Read");
    expect(dialog()).toHaveAccessibleName("Let agents on dev-laptop read memories?");
    expect(dialog()).toHaveTextContent("Agents there can search your memories and the project memories of the project they work in, and open them. They cannot save new ones.");
    yes("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Read");
    expect(api.setAccess).not.toHaveBeenCalled();
    press(await sw("dev-laptop", BRAIN), "Read");
    yes("Turn it on");
    await waitFor(() => expect(api.setAccess).toHaveBeenCalledWith("key-dev-laptop", "read", true));
    await act(async () => {});
    expect(cards().join(" ")).toContain("Brain: read. It takes effect at its next session.");
  });

  it("says what Read and write allows, and lowering to Read asks nothing", async () => {
    const { api } = show(fakes({ machines: [rep("a", { access: "read" }), rep("b")] }));
    press(await sw("a", BRAIN), "Read and write");
    expect(dialog()).toHaveAccessibleName("Let agents on a read and write memories?");
    expect(dialog()).toHaveTextContent("A change to a project memory is a request that a maintainer decides.");
    yes("Turn it on");
    await waitFor(() => expect(api.setAccess).toHaveBeenCalledWith("key-a", "readwrite", false));
    press(await sw("b", BRAIN), "Read");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(api.setAccess).toHaveBeenCalledWith("key-b", "read", false));
  });

  it("says what Memory mode does", async () => {
    const { api } = show();
    press(await sw("dev-laptop", MODE), "Memory");
    expect(dialog()).toHaveAccessibleName("Use the brain as the memory on dev-laptop?");
    expect(dialog()).toHaveTextContent("the search text is stored for you for 30 days");
    expect(dialog()).toHaveTextContent("Harness memory, under this machine's Memories button in My reporters, says how, and whether it is off. You are offered a one-time import.");
    yes("Turn it on");
    await waitFor(() => expect(api.setMode).toHaveBeenCalledWith("key-dev-laptop", "memory"));
  });

  it("asks before leaving Memory mode, and names the saved changes that are not sent", async () => {
    const { api } = show(fakes({ machines: [rep("a", { mode: "memory", outbox: 2 })] }));
    press(await sw("a", MODE), "Sync");
    expect(dialog()).toHaveAccessibleName("Use Sync on a instead of Memory?");
    expect(dialog()).toHaveTextContent("The offline copy on the machine is removed.");
    expect(dialog()).toHaveTextContent("2 saved changes still wait in its outbox. They are not sent.");
    yes("Use Sync");
    await waitFor(() => expect(api.setMode).toHaveBeenCalledWith("key-a", "sync"));
  });

  it("asks before turning the brain off only when changes wait, and otherwise just does it", async () => {
    const { api } = show(fakes({ machines: [rep("a", { mode: "memory", outbox: 1 }), rep("b")] }));
    press(await sw("a", BRAIN), "Off");
    expect(dialog()).toHaveAccessibleName("Turn the brain off on a?");
    expect(dialog()).toHaveTextContent("Its offline copy is removed.");
    expect(dialog()).toHaveTextContent("1 saved change still waits in its outbox. It is not sent.");
    yes("Turn it off");
    await waitFor(() => expect(api.setOn).toHaveBeenCalledWith("key-a", false));
    press(await sw("b", BRAIN), "Off");
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(api.setOn).toHaveBeenCalledWith("key-b", false));
  });

  it("turns the brain back on in Sync with folder sync Off, even before the server answers (#1689)", async () => {
    const never = () => vi.fn(() => new Promise<void>(() => {}));
    show(fakes({ machines: [rep("a", { mode: "memory", syncDirection: "both" })], api: { setOn: never(), setAccess: never() } }));
    press(await sw("a", BRAIN), "Off");
    await waitFor(async () => expect(pressed(await sw("a", BRAIN))).toBe("Off"));
    press(await sw("a", BRAIN), "Read");
    yes("Turn it on");
    await waitFor(async () => expect(pressed(await sw("a", MODE))).toBe("Sync"));
    expect(pressed(await sw("a", SYNC))).toBe("Off");
  });

  it("asks before Pull and Both ways, in the words of the Memories window, and Off asks nothing", async () => {
    const { api } = show(fakes({ machines: [rep("a", { syncDirection: "off" }), rep("b")] }));
    press(await sw("a", SYNC), "Pull");
    expect(dialog()).toHaveAccessibleName("Sync a's memory folders from the brain?");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    press(await sw("a", SYNC), "Both ways");
    expect(dialog()).toHaveAccessibleName("Sync a's memory folders both ways?");
    yes("Turn it on");
    await waitFor(() => expect(api.setSyncDirection).toHaveBeenCalledWith("key-a", "both"));
    press(await sw("b", SYNC), "Off");
    await waitFor(() => expect(api.setSyncDirection).toHaveBeenCalledWith("key-b", "off"));
  });

  it("has no note about an outbox the server does not send", () => {
    expect(questionFor(rep("a", { mode: "memory" }), { key: "key-a", sw: "brain", to: "off" })).toBeNull();
    expect(questionFor(rep("a", { mode: "memory" }), { key: "key-a", sw: "mode", to: "sync" })!.note).toBe("");
  });

  it("says when a change could not be saved", async () => {
    show(fakes({ api: { setOn: vi.fn(async () => Promise.reject(new Error("refused"))) } }));
    press(await sw("dev-laptop", BRAIN), "Off");
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: refused. Nothing changed.");
  });
});

describe("Re-link", () => {
  const open = async () => {
    fireEvent.click(within(await folderRow("A folder that moved")).getByRole("button", { name: "Re-link…" }));
    return screen.getByRole("dialog");
  };

  it("searches for the folder it is now and its project, and saves both", async () => {
    const { sync } = show();
    const d = await open();
    expect(d).toHaveAccessibleName("Re-link a folder that moved");
    expect(d).toHaveTextContent("On dev-laptop");
    expect(d).toHaveTextContent("The sync no longer finds this folder where it was, so it deletes nothing and waits. Choose where it is now. Its memories stay as they are.");
    const now = within(d).getByRole("combobox", { name: "The folder now" });
    expect(now).toHaveValue("The podium-old folder (14 memory files)");
    fireEvent.click(now);
    fireEvent.click(within(d).getByRole("option", { name: "The podium-docs folder (1 memory file)" }));
    fireEvent.change(now, { target: { value: "zzz" } });
    expect(within(d).getAllByText("No folder matches “zzz”.").length).toBeGreaterThan(0);
    // Esc closes the open list first, and then the window.
    now.focus();
    fireEvent.click(now);
    fireEvent.keyDown(now, { key: "Escape" });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(now).toHaveAttribute("aria-expanded", "false");
    const project = within(d).getByRole("combobox", { name: "Project" });
    fireEvent.change(project, { target: { value: "zz" } });
    expect(within(d).getAllByText("No project matches “zz”.").length).toBeGreaterThan(0);
    fireEvent.change(project, { target: { value: "gard" } });
    fireEvent.click(within(d).getByRole("option", { name: "garden-api" }));
    fireEvent.click(within(d).getByRole("button", { name: "Re-link" }));
    const from = { reporterKey: "key-dev-laptop", harness: "claude-code", folderId: "moved" };
    await waitFor(() => expect(sync.relink).toHaveBeenCalledWith(from, "docs"));
    await waitFor(() => expect(sync.setFolder).toHaveBeenCalledWith({ ...from, folderId: "old" }, { projectId: 5 }));
    await act(async () => {});
    expect(cards().join(" ")).toContain("Its next sync compares the folder with the brain as before.");
  });

  it("changes nothing on Cancel, or on Esc", async () => {
    const { sync } = show();
    fireEvent.click(within(await open()).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sync.relink).not.toHaveBeenCalled();
  });

  it("says when no other folder is there, and cannot re-link", async () => {
    show(fakes({ folders: [folder("moved", "dev-laptop", { state: "moved" })] }));
    fireEvent.click(await screen.findByRole("button", { name: "Re-link…" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("No other folder of this machine is there yet.");
    expect(screen.getByRole("button", { name: "Re-link" })).toBeDisabled();
  });

  it("says what failed, the re-link or the project saved with it", async () => {
    const refused = vi.fn(async () => Promise.reject(new RespondError(409, { error: "Already there." })));
    show(fakes({ sync: { relink: refused } }));
    fireEvent.click(within(await open()).getByRole("button", { name: "Re-link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not re-link the folder: Already there. Nothing changed.");
    cleanup();
    show(fakes({ sync: { setFolder: refused } }));
    const d = await open();
    fireEvent.click(within(d).getByRole("combobox", { name: "Project" }));
    fireEvent.click(within(d).getByRole("option", { name: "podium" }));
    fireEvent.click(within(d).getByRole("button", { name: "Re-link" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The folder is re-linked, but its project could not be saved: Already there.");
  });
});

describe("long, empty and unread lists", () => {
  it("pages both tables past 25 rows", async () => {
    const many = Array.from({ length: 30 }, (_, i) => rep(`m${String(i).padStart(2, "0")}`));
    show(fakes({ machines: many, folders: many.map((m, i) => folder(`f${String(i).padStart(2, "0")}`, m.machine)) }));
    const table = await machines();
    expect(within(table).getAllByRole("row")).toHaveLength(26);
    expect(within(await screen.findByTestId("settings-folders")).getAllByRole("row")).toHaveLength(26);
    for (const next of screen.getAllByRole("button", { name: "Next" })) fireEvent.click(next);
    expect(within(table).getAllByRole("row")).toHaveLength(6);
    expect(within(screen.getByTestId("settings-folders")).getAllByRole("row")).toHaveLength(6);
    for (const size of screen.getAllByRole("combobox").filter((c) => c.tagName === "SELECT")) fireEvent.change(size, { target: { value: "50" } });
    expect(within(table).getAllByRole("row")).toHaveLength(31);
    expect(within(screen.getByTestId("settings-folders")).getAllByRole("row")).toHaveLength(31);
  });

  it("says there is no machine or no folder yet", async () => {
    show(fakes({ machines: [], folders: [] }));
    expect(await screen.findByText("A machine shows here once it reports with your name.")).toBeInTheDocument();
    expect(screen.queryByText("The brain is off on all your machines")).toBeNull();
    cleanup();
    show(fakes({ folders: [] }));
    expect(await screen.findByText("No folders yet")).toBeInTheDocument();
  });

  it("says when the machines or the folders cannot be read", async () => {
    show(fakes({ api: { access: vi.fn(async () => Promise.reject(new Error("down"))) } }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load your machines: down");
    cleanup();
    const broken = { folders: vi.fn(async () => Promise.reject(new Error("folders down"))) };
    show(fakes({ sync: broken }));
    expect(await screen.findByRole("alert")).toHaveTextContent("folders down");
    expect((await row("dev-laptop")).lastElementChild).toHaveTextContent("…");
    cleanup();
    show(fakes({ machines: [rep("a", { on: false })], sync: broken }));
    expect(await screen.findByRole("alert")).toHaveTextContent("folders down");
  });

  it("reads again when the stream's counters move", async () => {
    const f = show();
    await machines();
    await act(async () => f.rerender(1));
    await waitFor(() => expect(f.api.access.mock.calls.length).toBeGreaterThan(1));
    expect(f.sync.folders.mock.calls.length).toBeGreaterThan(1);
  });

  it("takes back the folders' read error once a later read answers", async () => {
    const read = vi.fn(async () => ({ ok: true as const, folders: FOLDERS, projects: PROJECTS }));
    read.mockRejectedValueOnce(new Error("folders down"));
    const f = show(fakes({ sync: { folders: read } }));
    expect(await screen.findByRole("alert")).toHaveTextContent("folders down");
    await act(async () => f.rerender(1));
    expect(await screen.findByTestId("settings-folders")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the last page of a list that shrank under the one shown", async () => {
    const many = Array.from({ length: 60 }, (_, i) => rep(`m${String(i).padStart(2, "0")}`));
    let count = 60;
    const access = vi.fn(async () => ({ on: true, reporters: many.slice(0, count), projects: [], agents: [], others: [] }));
    const f = show(fakes({ api: { access }, folders: many.map((m, i) => folder(`f${String(i).padStart(2, "0")}`, m.machine)) }));
    const table = await machines();
    await screen.findByTestId("settings-folders");
    for (let page = 1; page < 3; page++) for (const next of screen.getAllByRole("button", { name: "Next" })) fireEvent.click(next);
    expect(within(table).getAllByRole("row")).toHaveLength(11);
    count = 40;
    await act(async () => f.rerender(1));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(16));
    expect(within(screen.getByTestId("settings-folders")).getAllByRole("row")).toHaveLength(16);
  });
});

describe("the page inside My memories", () => {
  const memories = { overview: vi.fn(async () => ({ ok: true, projects: [], global: 0, trash: 0 })) } as unknown as MemoriesApi;
  const access = { record: vi.fn() } as never;
  const quiet = { conflicts: vi.fn(async () => ({ ok: true, conflicts: [] })), waiting: vi.fn(async () => ({ ok: true, uploads: [] })) };
  const me = { enabled: true, signedIn: true, name: "Ed", id: 4, admin: false };

  it("opens from the menu's address, and is drawn locked while the Admin has the brain off", async () => {
    window.location.hash = "#/me/memories/settings/memories";
    const f = fakes({ on: false });
    render(<MyMemoriesPage me={me} brainOn={false} api={memories} brainAccess={f.api} sync={{ ...f.sync, ...quiet } as never} access={access} rev={0} accessRev={0} now={NOW} />);
    expect(await screen.findByText("Your Admin has not turned the brain on for this server.")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "My memories" })).toBeInTheDocument();
    expect(screen.queryByText("The brain is off")).toBeNull();
  });
});
