// The Status tab of a machine's Memories window (#1693, mockup/podium-my-reporters-brain.html "statusTab"): every state it draws, the warnings above the tabs, the Brain cell's notes and the read that keeps them true.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { BrainCell, BrainIndexing, MemoriesDialog, brainFacts, useBrainAccess } from "./BrainSwitches";
import { COPY_TTL_MS } from "./BrainStatusTab";
import type { BrainAccess, BrainReporter, BrainReporterState, BrainSwitchesApi, SyncApi } from "./respondApi";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const at = (day: number, h: number, m = 0) => Date.UTC(2026, 10, day, h, m);
const NOW = at(26, 15);
const state = (over: Partial<BrainReporterState> = {}): BrainReporterState => ({ line: "podium 1.8.0 ● 1 live · live brain", copy: { at: at(26, 14, 59), memories: 12 }, waiting: 0, outbox: [], reportedAt: NOW - 8000, ...over });
const rep = (over: Partial<BrainReporter> = {}): BrainReporter => ({
  key: "m1", machine: "build-box", os: "Linux", version: "1.8.0", option: "memory", mode: "memory", on: true, access: "readwrite", syncDirection: "off", importAsked: false, effective: "memory", canWrite: true, outbox: over.status?.waiting ?? 0, status: state(), state: "reporting", lastSeenAt: NOW - 20_000, ...over,
});
const read = (r: BrainReporter, over: Partial<BrainAccess> = {}): BrainAccess => ({ on: true, indexing: false, serverTime: NOW, reporters: [r], projects: [], agents: [], others: [], ...over });
const away = (over: Partial<BrainReporter> = {}) => rep({ state: "silent", lastSeenAt: at(25, 21, 10), status: state({ copy: { at: at(25, 21, 10), memories: 12 } }), ...over });

function Harness({ api, adminOn = true }: { api: BrainSwitchesApi; adminOn?: boolean }) {
  const s = useBrainAccess(api, true, adminOn, 0);
  return (
    <>
      <BrainIndexing data={s.data} />
      {s.data && <BrainCell r={s.data.reporters[0]} adminOn={adminOn} clock={s.data} />}
      <MemoriesDialog reporterKey="m1" state={s} adminOn={adminOn} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} opener={null} tab="status" onClose={() => {}} />
    </>
  );
}

async function show(data: BrainAccess, props: { adminOn?: boolean } = {}) {
  const access = vi.fn(async () => data);
  render(<Harness api={{ access } as unknown as BrainSwitchesApi} {...props} />);
  const dlg = await screen.findByRole("dialog", { name: "Memories on build-box" });
  return { dlg, access, panel: dlg.querySelector<HTMLElement>("#brain-panel")! };
}
const rowsOf = (panel: HTMLElement) => [...panel.querySelectorAll(".kvrow")].map((r) => `${r.querySelector("dt")!.textContent}: ${r.querySelector("dd")!.textContent}`);
const statusTabName = (dlg: HTMLElement) => within(dlg).getByRole("tab", { name: /^Status/ }).textContent;

describe("the Status tab of the Memories window (#1693)", () => {
  it("says a live machine in memory mode is live, what its copy holds, that nothing waits, and its own status line", async () => {
    const { panel, dlg } = await show(read(rep()));
    expect(rowsOf(panel)).toEqual(["Connection: Live Last report 20 s ago.", "Offline copy: Kept on this machine, refreshed Nov 26, 2:59 PM UTC. Used only if Podium cannot be reached. It expires after 3 days without contact."]);
    expect(panel).toHaveTextContent("Outbox: nothing waits to be sent.");
    expect(within(panel).getByRole("heading", { name: "The session's status line" })).toBeInTheDocument();
    expect(panel.querySelector("p.code")).toHaveTextContent("podium 1.8.0 ● 1 live · live brain");
    expect(panel.querySelector(".warnbar")).toBeNull();
    expect(statusTabName(dlg)).toBe("Status");
  });

  it("says sync mode keeps no copy, and draws no outbox and no status line when there is none", async () => {
    const { panel } = await show(read(rep({ mode: "sync", effective: "sync", status: state({ copy: null, line: null }) })));
    expect(rowsOf(panel)).toEqual(["Connection: Live Last report 20 s ago.", "Offline: Sync mode keeps no copy. A sync missed now happens when the next session starts."]);
    expect(panel).not.toHaveTextContent("Outbox");
    expect(panel).not.toHaveTextContent("status line");
  });

  it("says the server is re-indexing, on the page, above the tabs and in the tab", async () => {
    const { panel } = await show(read(rep(), { indexing: true }));
    expect(screen.getByTestId("brain-indexing")).toHaveTextContent("The brain is being re-indexed. Search is back shortly. Your settings can still be changed.");
    expect(panel.querySelector(".warnbar")).toHaveTextContent("The brain is being re-indexed.");
    expect(rowsOf(panel)).toEqual(["Connection: Re-indexing The server answers that search is back shortly.", "In use: The offline copy from Nov 26, 2:59 PM UTC, until the index is built."]);
  });

  it("says a sync mode machine's tools answer that search is back shortly while the index builds", async () => {
    const { panel } = await show(read(rep({ mode: "sync", effective: "sync", status: state({ copy: null }) }), { indexing: true }));
    expect(rowsOf(panel)[1]).toBe("In use: Memory tools answer that search is back shortly.");
  });

  it("says an offline machine is offline, with its copy, its outbox at the last report and the line marked so", async () => {
    const outbox = [
      { name: "feedback_run-migrations-before-tests", kind: "create" as const, at: at(25, 22, 2) },
      { name: "project_checkout-retries", kind: "save" as const, at: at(25, 22, 40) },
      { name: "<img src=x>", kind: "request" as const, at: at(26, 0, 15) },
    ];
    const { panel, dlg } = await show(read(away({ status: state({ copy: { at: at(25, 21, 10), memories: 12 }, waiting: 3, outbox }) })));
    expect(panel.querySelector(".warnbar")).toHaveTextContent("Not heard from since Nov 25, 9:10 PM UTC. If it cannot reach Podium, its sessions use the offline copy of that time, until Nov 28, 9:10 PM UTC.");
    expect(rowsOf(panel)).toEqual(["Connection: Offline", "Offline copy: Dated Nov 25, 9:10 PM UTC. Expires Nov 28, 9:10 PM UTC, 3 days after the last contact. It holds names, descriptions and texts of your memories and the project's, not resources."]);
    expect(within(panel).getByRole("heading", { name: "Outbox: 3 waiting to be sent" })).toBeInTheDocument();
    expect(within(panel).getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      "feedback_run-migrations-before-testsA new memory. Saved Nov 25, 10:02 PM UTC.Waiting",
      "project_checkout-retriesA change to your memory. Saved Nov 25, 10:40 PM UTC.Waiting",
      "<img src=x>A change request. Saved Nov 26, 12:15 AM UTC.Waiting",
    ]);
    expect(panel.querySelector("img")).toBeNull();
    expect(panel).toHaveTextContent("As this machine last reported it. Each is sent when it reaches Podium.");
    expect(panel).toHaveTextContent("The session's status line at the last report");
    expect(statusTabName(dlg)).toBe("Status3");
  });

  it("says nothing was waiting at the last report for an offline machine with an empty outbox", async () => {
    const { panel } = await show(read(away()));
    expect(panel).toHaveTextContent("Outbox: nothing was waiting at the last report.");
    expect(panel).not.toHaveTextContent("nothing waits to be sent");
  });

  it("says an offline sync mode machine loses nothing", async () => {
    const { panel } = await show(read(away({ mode: "sync", effective: "sync", status: state({ copy: null }) })));
    expect(panel.querySelector(".warnbar")).toHaveTextContent("Agents there cannot reach memories. Nothing is lost: the next sync compares both sides.");
    expect(rowsOf(panel)).toEqual(["Connection: Offline"]);
  });

  it("says when the copy expired, three days after it was made", async () => {
    const { panel } = await show(read(away({ lastSeenAt: at(22, 11, 30), status: state({ copy: { at: at(22, 11, 30), memories: 4 } }) })));
    expect(panel.querySelector(".warnbar")).toHaveTextContent("The offline copy expired on Nov 25. Sessions on this machine have no memories until it reaches Podium again.");
    expect(rowsOf(panel)).toEqual(["Connection: Offline", "Offline copy: Dated Nov 22, 11:30 AM UTC. Expired Nov 25, 11:30 AM UTC."]);
    expect(panel.querySelector(".kv .badge")).toHaveClass("bad");
  });

  it("says since when a sync mode machine gone three days was last heard from", async () => {
    const { panel } = await show(read(away({ mode: "sync", effective: "sync", lastSeenAt: at(22, 9), status: state({ copy: null }) })));
    expect(panel.querySelector(".warnbar")).toHaveTextContent("Not heard from since Nov 22. Agents there cannot reach memories.");
  });

  it("keeps the copy's period at the reporter's own", () => {
    const source = readFileSync(resolve(process.cwd(), "../plugin/core/brainOffline.ts"), "utf8");
    expect(source).toContain("export const COPY_TTL_MS = 3 * 86_400_000;");
    expect(COPY_TTL_MS).toBe(3 * 86_400_000);
  });

  it("pages an outbox longer than 25 rows, and counts all that wait", async () => {
    const outbox = Array.from({ length: 60 }, (_, i) => ({ name: `note-${i + 1}`, kind: "create" as const, at: at(26, 14) }));
    const { panel } = await show(read(rep({ status: state({ waiting: 140, outbox }) })));
    expect(within(panel).getByRole("heading", { name: "Outbox: 140 waiting to be sent" })).toBeInTheDocument();
    expect(within(panel).getAllByRole("listitem")).toHaveLength(50);
    expect(panel).toHaveTextContent("Showing 1 to 50 of 60");
    fireEvent.click(within(panel).getByRole("button", { name: "Next" }));
    expect(within(panel).getAllByRole("listitem")).toHaveLength(10);
    expect(panel).toHaveTextContent("note-60");
  });

  it("shows the last known state of a machine that has not said what it allows since the server restarted", async () => {
    const { panel } = await show(read(away({ option: null, effective: "off", state: "restart" })));
    expect(panel).not.toHaveTextContent("has not said");
    // The reporters table's word for it.
    expect(rowsOf(panel)[0]).toBe("Connection: Not since restart");
  });

  it("says an idle machine is idle, with no warning, and still marks what it last reported", async () => {
    const { panel } = await show(read(rep({ state: "idle", lastSeenAt: NOW - 5 * 60_000 })));
    expect(rowsOf(panel)).toEqual(["Connection: Idle Last report 5 min ago.", "Offline copy: Kept on this machine, refreshed Nov 26, 2:59 PM UTC. Used only if Podium cannot be reached. It expires after 3 days without contact."]);
    expect(panel.querySelector(".warnbar")).toBeNull();
    expect(panel).toHaveTextContent("Outbox: nothing was waiting at the last report.");
    expect(panel).toHaveTextContent("The session's status line at the last report");
    expect(screen.getByTestId("brain-cell")).not.toHaveTextContent("Offline");
  });

  it("names the project of a change request when the machine said it", async () => {
    const outbox = [{ name: "reference_reset", kind: "request" as const, at: at(26, 0, 15), project: "podium" }, { name: "n", kind: "save" as const, at: at(26, 0, 16), project: "podium" }];
    const { panel } = await show(read(rep({ status: state({ waiting: 2, outbox }) })));
    expect(within(panel).getAllByRole("listitem").map((l) => l.querySelector(".sub")!.textContent)).toEqual(["A change request in podium. Saved Nov 26, 12:15 AM UTC.", "A change to your memory. Saved Nov 26, 12:16 AM UTC."]);
  });

  it("is read-only on every tab for a refused machine, in the mockup's words", async () => {
    const r = rep({ version: "1.7.2", option: null, effective: "off", status: null, state: "silent", on: false, refused: true, harness: "claude-code", lastSeenAt: at(24, 16, 12) });
    const data = read(r, { projects: [{ id: 1, name: "podium" }] });
    const { panel, dlg } = await show(data);
    const tab = (name: string) => fireEvent.click(within(dlg).getByRole("tab", { name: new RegExp(`^${name}`) }));
    expect(dlg).toHaveTextContent("Nothing here can be changed until this machine connects again.");
    tab("Settings");
    const box = within(panel).getByTestId("reconnect");
    expect(within(box).getAllByRole("listitem").map((l) => l.textContent)).toEqual([
      "Update podium-reporter there. Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins.",
      "Install a reporter config. Save the file in ~/.podium/ on that machine and make it readable by you only (chmod 600). Copy the file your other machines use, or ask an Admin for a new one. Admin > People > Reissue config stops the old file on every machine that has it, so each then needs the new one.",
      "Start a new Claude Code session there. A session already running does not pick the file up. podium-reporter needs Node.js on the machine's PATH.",
    ]);
    for (const b of within(panel).getAllByRole("button")) expect(b).toBeDisabled();
    expect(panel).not.toHaveTextContent("Agents see your memories");
    for (const [name, words] of [
      ["Folders", "Nothing syncs: Podium refuses this reporter, and it has never had the brain."],
      ["No git remote", "No directory is listed: this machine has never had the brain, and Podium refuses its reporter."],
      ["Harness memory", "This machine has never used memory mode, so its harness keeps its own memory. No import can be asked for while Podium refuses its reporter."],
      ["Maintainer", "Needs reporter 1.8 or later and a reporter config. What you chose here is kept."],
    ] as const) {
      tab(name);
      expect(panel).toHaveTextContent(words);
      expect(panel.querySelector(".warnbar")).toHaveTextContent("Podium refuses this reporter.");
    }
    expect(within(panel).getByRole("switch")).toBeDisabled();
  });

  it("says why there is none for a brain that is off, turned off by the Admin, or a reporter older than it", async () => {
    const offWords = "The brain is off on this machine, so there is no connection or offline copy to show.";
    for (const [r, adminOn] of [[rep({ on: false, effective: "off" }), true], [rep({ effective: "off" }), false], [rep({ option: "off", effective: "off", status: null }), true]] as const) {
      const { panel, dlg } = await show(read(r), { adminOn });
      expect(panel).toHaveTextContent(offWords);
      expect(panel).not.toHaveTextContent("Connection");
      expect(statusTabName(dlg)).toBe("Status");
      cleanup();
    }
    const { panel } = await show(read(rep({ version: "1.7.2", option: null, effective: "off", status: null })));
    expect(panel).toHaveTextContent("There is no brain status until this reporter is updated.");
  });

  it("says a refused machine is revoked, with no status line", async () => {
    const r = rep({ version: "1.7.2", option: null, effective: "off", status: null, state: "silent", refused: true, lastSeenAt: at(24, 16, 12) });
    const { panel } = await show(read(r));
    expect(panel.querySelector(".warnbar")).toHaveTextContent("Podium refuses this reporter. Nothing accepted since Nov 24, 4:12 PM UTC.");
    expect(rowsOf(panel)).toEqual([
      "Connection: Revoked Podium refuses what it sends.",
      "Last report: Nov 24, 4:12 PM UTC, before this server was updated to 1.8. Reporter 1.7.2.",
      "Sign-in: A token over plain HTTP, refused from 1.8. It needs a reporter config.",
      "Sessions: Not shown on the wall. Podium only watches, so they are not stopped.",
      "Messaging: Nothing is sent or received. Your links and rights are kept.",
      "Brain: It never had the brain, so it holds no offline copy and nothing waits to be sent.",
    ]);
    expect(panel).not.toHaveTextContent("status line");
  });

  it("asks again while the window is open, so a quiet machine stops reading as live, and stops when it closes", async () => {
    vi.useFakeTimers();
    let data = read(rep());
    const access = vi.fn(async () => data);
    const { unmount } = render(<Harness api={{ access } as unknown as BrainSwitchesApi} />);
    await act(async () => {});
    data = read(away());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(access).toHaveBeenCalledTimes(2);
    expect(rowsOf(document.querySelector<HTMLElement>("#brain-panel")!)[0]).toBe("Connection: Offline");
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(access).toHaveBeenCalledTimes(2);
  });
});

describe("what the Brain cell says of a machine that is not live or has changes waiting (#1693)", () => {
  const items = async (data: BrainAccess) => {
    await show(data);
    fireEvent.click(screen.getByRole("button", { name: "Brain on build-box: Memory", hidden: true }));
    return [...document.querySelectorAll(".mm-titem")].map((e) => e.textContent);
  };
  it("names the offline copy and what waits", async () => {
    expect(await items(read(away({ status: state({ copy: { at: at(25, 21, 10), memories: 1 }, waiting: 3 }) })))).toEqual(["Offline copy, Nov 25It expires after 3 days without contact.See Status", "3 waiting to be sentSee what is waiting"]);
  });
  it("names an expired copy by the day it expired, and the rebuilding index", async () => {
    expect(await items(read(away({ lastSeenAt: at(22, 9), status: state({ copy: { at: at(22, 9), memories: 1 } }) })))).toEqual(["Offline copy expired Nov 25No memories until the machine reconnects.See Status"]);
    cleanup();
    expect(await items(read(rep(), { indexing: true }))).toEqual(["Offline copy, Nov 26Podium is rebuilding its search index.See Status"]);
  });
});

describe("after a server restart, before the machine has said what it allows again (#1693)", () => {
  const items = (data: BrainAccess) => brainFacts(data.reporters[0]!, true, data);

  it("says what the stored status says in the Brain cell, as the tab does, and not \"Not said\"", () => {
    const r = away({ option: null, effective: "off", canWrite: false, status: state({ copy: { at: at(25, 21, 10), memories: 1 }, waiting: 3 }) });
    const facts = items(read(r));
    expect(facts.word).toBe("Memory");
    expect(facts.items.map((i) => i.title)).toEqual(["Offline copy, Nov 25", "3 waiting to be sent"]);
  });

  it("says Off for a machine whose brain is off", () => {
    expect(items(read(rep({ option: null, effective: "off", on: false })))).toMatchObject({ word: "Off", items: [] });
  });
});

describe("a read that lands late (#1693)", () => {
  it("never takes back what a newer read or change showed", async () => {
    const replies: ((v: BrainAccess) => void)[] = [];
    const access = vi.fn(() => new Promise<BrainAccess>((done) => replies.push(done)));
    const setOn = vi.fn(async () => ({}));
    const hook = renderHook(() => useBrainAccess({ access, setOn } as unknown as BrainSwitchesApi, true, true, 0));
    const answer = (i: number, on: boolean) => act(async () => replies[i]!(read(rep({ on }))));
    const shown = () => hook.result.current.data!.reporters[0]!.on;
    await answer(0, true);
    // A timed read is out when the person switches the brain off; it answers afterwards with what was.
    act(() => void hook.result.current.refresh());
    act(() => void hook.result.current.setOn(rep(), false));
    await answer(1, true);
    expect(shown()).toBe(false);
    // Two timed reads answering out of order: the older one is dropped.
    await answer(2, false);
    act(() => void hook.result.current.refresh());
    act(() => void hook.result.current.refresh());
    await answer(4, true);
    await answer(3, false);
    expect(shown()).toBe(true);
  });
});

describe("a folder the Brain cell named (#1693)", () => {
  const folder = (folderId: string, label: string, stateOf: "ok" | "moved") => ({
    reporterKey: "m1", machine: "build-box", harness: "claude-code", folderId, label, files: 1, state: stateOf, projectId: null, projectName: null, named: false, includeGlobal: false, pinnedOnly: false, lastSynced: null,
    index: { all: { count: 0, bytes: 0 }, pinned: { count: 0, bytes: 0 } }, relinkTo: [],
  });

  it("is marked and takes the focus when the Folders tab opens", async () => {
    const r = rep({ mode: "sync", effective: "sync", syncDirection: "pull" });
    const access = vi.fn(async () => read(r));
    const sync = { folders: vi.fn(async () => ({ folders: [folder("a", "The a memory folder", "ok"), folder("z", "The z memory folder", "moved")], projects: [] })) } as unknown as SyncApi;
    function Page() {
      const s = useBrainAccess({ access } as unknown as BrainSwitchesApi, true, true, 0);
      return <MemoriesDialog reporterKey="m1" state={s} adminOn sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} opener={null} tab="fold" target="z" sync={sync} onClose={() => {}} />;
    }
    render(<Page />);
    const row = (await screen.findByText("The z memory folder")).closest("tr")!;
    await vi.waitFor(() => expect(row).toHaveClass("mm-target"));
    await vi.waitFor(() => expect(within(row).getByRole("button", { name: "Re-link…" })).toHaveFocus());
    // Once: coming back to the tab leaves the focus where the person put it.
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    fireEvent.click(screen.getByRole("tab", { name: /^Folders/ }));
    const again = (await screen.findByText("The z memory folder")).closest("tr")!;
    await new Promise((done) => setTimeout(done, 50));
    expect(again).toHaveClass("mm-target");
    expect(within(again).getByRole("button", { name: "Re-link…" })).not.toHaveFocus();
  });
});
