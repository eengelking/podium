// My reporters > Brain (#1395, mockup/podium-my-reporters-brain.html): the Brain column and its note, the Memories window with its six tabs, the words each says, and the page notes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { BrainAdminOff, BrainCell, BrainIntro, BrainReporters, MemoriesDialog, brainFacts, memoryModeWords, useBrainAccess, whyNot, type BrainTab } from "./BrainSwitches";
import { MEMORY_MODE_LIMITS } from "../../../plugin/core/protocol";
import { resetNoticeBoard, useNotices } from "./components/noticeStore";
import type { BrainAccess, BrainReporter, BrainSwitchesApi, SyncApi, SyncFolder } from "./respondApi";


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
  resetNoticeBoard();
  cleanup();
  vi.useRealTimers();
});

const laptop: BrainReporter = { key: "m1", machine: "laptop", os: "macOS", version: "1.8.0", option: "memory", mode: "sync", on: false, access: "read", syncDirection: "off", importAsked: false, effective: "off", canWrite: false, outbox: 0, status: null, state: "reporting", lastSeenAt: 0 };

function api(initial: BrainAccess, fail = false) {
  let data = initial;
  const calls: string[] = [];
  const eff = (r: BrainReporter) => (data.on && r.on && r.option ? (r.option === "sync" || r.mode === "sync" ? "sync" : "memory") : "off");
  const put = (key: string, to: Partial<BrainReporter>) => {
    data = { ...data, reporters: data.reporters.map((r) => (r.key === key ? { ...r, ...to } : r)) };
    data = { ...data, reporters: data.reporters.map((r) => ({ ...r, effective: eff(r), canWrite: eff(r) !== "off" && r.access === "readwrite" })) };
  };
  const a: BrainSwitchesApi = {
    access: vi.fn(async () => data),
    setMode: vi.fn(async (key, mode) => {
      calls.push(`mode ${key} ${mode}`);
      if (fail) throw new Error("The server said no");
      put(key, { mode, on: true });
      return { ok: true as const, mode, on: true };
    }),
    setOn: vi.fn(async (key, on) => {
      calls.push(`on ${key} ${on}`);
      if (fail) throw new Error("The server said no");
      put(key, { on });
      return { ok: true as const, mode: data.reporters.find((r) => r.key === key)!.mode, on };
    }),
    setAccess: vi.fn(async (key, access, turnOn) => {
      calls.push(`access ${key} ${access} ${turnOn}`);
      if (fail) throw new Error("The server said no");
      put(key, turnOn ? { access, on: true } : { access });
      return { ok: true as const, mode: data.reporters.find((r) => r.key === key)!.mode, on: true, access };
    }),
    importAsk: vi.fn(async (key, ask) => {
      calls.push(`import ${key} ${ask}`);
      if (fail) throw new Error("The server said no");
      put(key, { importAsked: ask });
      return { ok: true as const, asked: ask };
    }),
    setSyncDirection: vi.fn(async (key, syncDirection) => {
      calls.push(`sync ${key} ${syncDirection}`);
      if (fail) throw new Error("The server said no");
      put(key, { syncDirection });
      return { ok: true as const, syncDirection };
    }),
    setAgent: vi.fn(async (key, projectId, allow) => {
      calls.push(`agent ${key} ${projectId} ${allow}`);
      data = { ...data, agents: allow ? [...data.agents, { reporterKey: key, projectId }] : data.agents.filter((g) => !(g.reporterKey === key && g.projectId === projectId)) };
      return { ok: true as const, allow };
    }),
  };
  return { a, calls };
}
const base: BrainAccess = { on: true, indexing: false, serverTime: 0, reporters: [laptop], projects: [], agents: [], others: [] };

/** The table and the window, as My reporters holds them. */
function Page({ a, adminOn = true, sessions = [], tab, rev = 0, sync }: { a: BrainSwitchesApi; rev?: number; adminOn?: boolean; sessions?: { harness?: string; machine?: { id: string } }[]; tab?: BrainTab; sync?: SyncApi }) {
  const state = useBrainAccess(a, true, adminOn, rev);
  const [open, setOpen] = useState<{ key: string; el: HTMLElement | null; tab?: BrainTab } | null>(tab ? { key: "m1", el: null, tab } : null);
  return (
    <>
      <BrainAdminOff data={state.data} />
      <BrainIntro data={state.data} />
      <BrainReporters state={state} adminOn={adminOn} onOpen={(key, el) => setOpen({ key, el })} onGo={(key, t, el) => setOpen({ key, el, tab: t })} />
      {open && <MemoriesDialog reporterKey={open.key} state={state} adminOn={adminOn} sessions={sessions} opener={open.el} tab={open.tab} {...(sync ? { sync } : {})} onClose={() => setOpen(null)} />}
    </>
  );
}
const openWindow = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
  return screen.findByRole("dialog", { name: /Memories on laptop/ });
};

describe("the page reads the switches again when the stream says they changed (#1395)", () => {
  it("reads once on mount and again each time the stream's brain-access counter moves, and not on a timer", async () => {
    vi.useFakeTimers();
    const { a } = api(base);
    const { rerender } = renderHook(({ rev }) => useBrainAccess(a, true, true, rev), { initialProps: { rev: 0 } });
    await act(async () => {});
    expect(a.access).toHaveBeenCalledTimes(1);
    // Nothing moved, so a minute passes without a read.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(a.access).toHaveBeenCalledTimes(1);
    rerender({ rev: 1 });
    await act(async () => {});
    expect(a.access).toHaveBeenCalledTimes(2);
    rerender({ rev: 1 });
    await act(async () => {});
    expect(a.access).toHaveBeenCalledTimes(2);
  });
});

describe("two changes made faster than the server answers (#1617)", () => {
  /** A server that answers a save only when told to, and keeps what it was sent in the order it came. */
  const slow = () => {
    let held: BrainReporter = laptop;
    const sent: string[] = [];
    const answers: ((ok: boolean) => void)[] = [];
    const save = (name: string, to: Partial<BrainReporter>) => {
      sent.push(name);
      return new Promise((done, fail) => answers.push((ok) => (ok ? ((held = { ...held, ...to }), done({ ok: true })) : fail(new Error("The server said no")))));
    };
    const a = {
      access: vi.fn(async () => ({ ...base, reporters: [held] })),
      setAccess: (_key: string, access: BrainReporter["access"], turnOn: boolean) => save(`access ${access} ${turnOn}`, { access, ...(turnOn ? { on: true, mode: "sync" as const } : {}) }),
      setMode: (_key: string, mode: "sync" | "memory") => save(`mode ${mode}`, { mode, on: true }),
    } as unknown as BrainSwitchesApi;
    return { a, sent, answer: (i: number, ok = true) => act(async () => answers[i]!(ok)) };
  };
  const start = async (x: ReturnType<typeof slow>) => {
    const hook = renderHook(({ rev }) => useBrainAccess(x.a, true, true, rev), { initialProps: { rev: 0 } });
    await act(async () => {});
    const shown = () => hook.result.current.data!.reporters[0]!;
    return { hook, shown };
  };

  it("sends the second only once the first is saved, so the server cannot store them the wrong way round", async () => {
    const x = slow();
    const { hook, shown } = await start(x);
    await act(async () => void hook.result.current.setAccess(shown(), "read"));
    await act(async () => void hook.result.current.setMode(shown(), "memory"));
    // Both are on the page at once, and only the first is on its way.
    expect(shown()).toMatchObject({ on: true, mode: "memory" });
    expect(x.sent).toEqual(["access read true"]);
    await x.answer(0);
    expect(x.sent).toEqual(["access read true", "mode memory"]);
    await x.answer(1);
    expect(shown()).toMatchObject({ on: true, mode: "memory" });
  });

  it("does not take the second back when the first is saved, or when the stream says something changed", async () => {
    const x = slow();
    const { hook, shown } = await start(x);
    await act(async () => void hook.result.current.setAccess(shown(), "read"));
    await act(async () => void hook.result.current.setMode(shown(), "memory"));
    await x.answer(0);
    expect(shown().mode).toBe("memory");
    // The server signals the first save on the stream while the second is still out.
    hook.rerender({ rev: 1 });
    await act(async () => {});
    expect(shown().mode).toBe("memory");
    await x.answer(1);
    expect(shown().mode).toBe("memory");
  });

  it("still sends the second when the first is refused, and says the first was not saved", async () => {
    const x = slow();
    const { hook, shown } = await start(x);
    await act(async () => void hook.result.current.setAccess(shown(), "read"));
    await act(async () => void hook.result.current.setMode(shown(), "memory"));
    await x.answer(0, false);
    expect(hook.result.current.err).toContain("Could not save the change: The server said no.");
    expect(x.sent).toEqual(["access read true", "mode memory"]);
    await x.answer(1);
    expect(shown()).toMatchObject({ on: true, mode: "memory" });
  });
});

describe("why a mode is not what sessions do", () => {
  it("says nothing when the brain is off or the mode is what runs", () => {
    expect(whyNot(true, laptop)).toBeNull();
    expect(whyNot(true, { ...laptop, on: true })).toBeNull();
  });
  it("names the Admin, the machine and an older reporter, in that order", () => {
    expect(whyNot(false, { ...laptop, on: true })).toMatch(/Admin/);
    expect(whyNot(true, { ...laptop, on: true, option: null })).toMatch(/not said/);
    expect(whyNot(true, { ...laptop, on: true, option: "off" })).toMatch(/not allowed the brain/);
    expect(whyNot(true, { ...laptop, on: true, mode: "memory", option: "sync" })).toBe("This machine allows only Sync.");
  });
});

describe("the Brain cell", () => {
  it("is a word with the mark of its state: a check for Sync and Memory, a hollow circle for Off", () => {
    const { rerender } = render(<BrainCell r={{ ...laptop, on: true, effective: "sync" }} adminOn />);
    expect(screen.getByTestId("brain-cell")).toHaveTextContent("Sync");
    expect(screen.getByTestId("brain-cell")).toHaveClass("badge", "ok");
    expect(document.querySelector(`[role="dialog"][aria-label="Brain on laptop"]`)).toHaveTextContent("Sync mode, read onlyLiveNothing needs you.");
    rerender(<BrainCell r={laptop} adminOn />);
    expect(screen.getByTestId("brain-cell")).toHaveClass("badge", "off");
    expect(screen.getByTestId("brain-cell").querySelector("svg circle")).not.toBeNull();
  });
  it("opens a note on a word that needs one: a heading, a badged item for each thing, and where to go", () => {
    const go = vi.fn();
    render(<BrainCell r={{ ...laptop, option: "off" }} adminOn onGo={go} />);
    const word = screen.getByRole("button", { name: "Brain on laptop: Off" });
    expect(word).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(word);
    expect(word).toHaveAttribute("aria-expanded", "true");
    const note = screen.getByRole("dialog", { name: "Brain on laptop" });
    expect(note).toHaveTextContent("Off");
    expect(within(note).getByText("Not allowed on this machine")).toBeInTheDocument();
    fireEvent.click(within(note).getByRole("button", { name: /See how in Settings/ }));
    expect(go).toHaveBeenCalledWith("m1", "set", word, undefined);
  });
  it("closes with Escape and gives the focus back to the word", () => {
    render(<BrainCell r={{ ...laptop, option: null }} adminOn />);
    const word = screen.getByRole("button", { name: /Brain on laptop/ });
    fireEvent.click(word);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(word).toHaveAttribute("aria-expanded", "false");
    expect(word).toHaveFocus();
  });
  it("says why it is Off when the person did not choose it", () => {
    const f = (r: BrainReporter, adminOn = true) => brainFacts(r, adminOn);
    expect(f(laptop, false).items[0]).toMatchObject({ title: "Turned off by your Admin" });
    expect(f({ ...laptop, option: "off" }).items[0]).toMatchObject({ title: "Not allowed on this machine", go: "See how in Settings", tab: "set" });
    expect(f({ ...laptop, option: null })).toMatchObject({ word: "Not said", kind: "serious" });
    expect(f({ ...laptop, option: "sync", mode: "memory", on: true, effective: "sync" }).items[0]).toMatchObject({ title: "Memory not allowed there", go: "See Harness memory", tab: "own" });
    expect(f({ ...laptop, on: true, effective: "memory" })).toMatchObject({ kind: "ok", word: "Memory", items: [{ title: "Live", text: "Nothing needs you." }] });
    expect(f({ ...laptop, on: true, effective: "sync", state: "idle" }).items).toMatchObject([{ title: "Idle", text: "Nothing needs you." }]);
    expect(f(laptop, false).kind).toBe("off");
  });
  it("says a refused reporter and an older one need something first", () => {
    const refused = brainFacts({ ...laptop, refused: true, harness: "opencode" }, true);
    expect(refused).toMatchObject({ kind: "bad", word: "Refused", head: "Podium refuses this reporter" });
    expect(refused.items.map((i) => [i.title, i.go ?? null])).toEqual([["Needs a certificate", null], ["Update, and install a reporter config", "See how in Settings"]]);
    const old = brainFacts({ ...laptop, option: null, version: "1.7.2", harness: "claude-code" }, true);
    expect(old).toMatchObject({ kind: "serious", word: "Needs update", head: "Reporter 1.7.2 is older than the brain" });
    expect(old.items).toMatchObject([{ title: "Update to 1.8 or later", text: "Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins. It has a reporter config, so the rest keeps working.", go: "See Settings" }]);
  });
  it("names the memory folders that need the person, only where folders sync and the machine can be heard", () => {
    const clock = { serverTime: 1_000_000, indexing: false };
    const r: BrainReporter = { ...laptop, on: true, effective: "sync", syncDirection: "both", state: "reporting", lastSeenAt: 999_000, folders: { moved: ["a"], first: ["b", "c"], noproject: ["d"] } };
    const items = brainFacts(r, true, clock).items;
    expect(items.map((i) => [i.kind, i.title, i.go, i.target])).toEqual([
      ["bad", "1 folder moved", "Re-link in Folders", "a"],
      ["soon", "2 first syncs wait", "Open it in Folders", "b"],
      ["off", "1 folder has no project", "Name its project in Folders", "d"],
    ]);
    expect(brainFacts({ ...r, syncDirection: "off" }, true, clock).items).toMatchObject([{ title: "Live" }]);
    expect(brainFacts({ ...r, state: "silent" }, true, clock).items.map((i) => i.title)).not.toContain("1 folder moved");
    expect(brainFacts({ ...r, folders: { moved: [], first: ["b"], noproject: ["d", "e"] } }, true, clock).items.map((i) => i.title)).toEqual(["1 first sync waits", "2 folders have no project"]);
  });
  it("waits for the read", () => {
    render(<BrainCell r={undefined} adminOn />);
    expect(screen.getByText("…")).toBeInTheDocument();
  });
});

describe("the page notes", () => {
  it("says the Admin turned the brain off for the server, in the mockup's words", async () => {
    render(<Page a={api({ ...base, on: false }).a} adminOn={false} />);
    expect(await screen.findByTestId("brain-admin-off")).toHaveTextContent("Your Admin has turned the brain off for this server. No agent can save or find memories, and no folder syncs. Your choices and memories are kept.");
    expect(screen.queryByTestId("brain-intro")).toBeNull();
  });
  it("says the brain is off on all machines until one is on, and not once one is", async () => {
    const { unmount } = render(<Page a={api(base).a} />);
    expect(await screen.findByTestId("brain-intro")).toHaveTextContent("The brain is off on all your machines");
    expect(screen.getByTestId("brain-intro")).toHaveTextContent("Turn it on for one machine with its Memories button. Its agents can then find memories (Read), or find and save them (Read and write).");
    unmount();
    render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, effective: "sync" }] }).a} />);
    await screen.findByTestId("brain-table");
    expect(screen.queryByTestId("brain-intro")).toBeNull();
  });
  it("says why it cannot be read, and that a person with no reporter has none yet", async () => {
    const down: BrainSwitchesApi = { ...api(base).a, access: vi.fn(async () => { throw new Error("offline"); }) };
    const { unmount } = render(<Page a={down} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the brain's switches: offline.");
    unmount();
    render(<Page a={api({ ...base, reporters: [] }).a} />);
    expect(await screen.findByText(/A machine shows here once it reports with your name/)).toBeInTheDocument();
  });
});

describe("the Memories window", () => {
  it("has all six tabs, in the mockup's order, and the saved line and Close", async () => {
    render(<Page a={api(base).a} />);
    const dlg = await openWindow();
    expect(within(dlg).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Settings", "Status", "Folders", "No git remote", "Harness memory", "Maintainer"]);
    expect(dlg).toHaveTextContent("Changes save as you make them and take effect at the next session.");
    expect(within(dlg).getByRole("button", { name: "Close" })).toBeInTheDocument();
  });
  it("moves between tabs with the arrow keys", async () => {
    render(<Page a={api(base).a} />);
    const dlg = await openWindow();
    const tabs = within(dlg).getAllByRole("tab");
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tabs[1]!, { key: "ArrowLeft" });
    fireEvent.keyDown(tabs[0]!, { key: "ArrowLeft" });
    expect(tabs[5]).toHaveAttribute("aria-selected", "true");
  });
  it("opens on the tab a note asked for", async () => {
    render(<Page a={api({ ...base, reporters: [{ ...laptop, option: "off" }] }).a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Brain on laptop: Off" }));
    fireEvent.click(screen.getByRole("button", { name: /See how in Settings/ }));
    expect(within(await screen.findByRole("dialog", { name: /Memories on laptop/ })).getByRole("tab", { name: "Settings" })).toHaveAttribute("aria-selected", "true");
  });
  it("starts off, turns the brain on in Sync, keeps the chosen mode while off and returns to it", async () => {
    const x = api(base);
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    expect(within(within(dlg).getByRole("group", { name: "Brain on laptop" })).getByRole("button", { name: "Off", pressed: true })).toBeInTheDocument();
    // Mode waits for Brain, and the mode the person has chosen is still shown.
    expect(within(dlg).getByRole("group", { name: "Mode on laptop" }).querySelectorAll("button:disabled")).toHaveLength(2);
    expect(within(dlg).getByRole("button", { name: "Sync", pressed: true })).toBeInTheDocument();
    expect(dlg).toHaveTextContent("Turn Brain on first.");
    expect(dlg).toHaveTextContent("Agents there have no memory tools. The harness keeps its own memory, and no file is read or written.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Read" }));
    await waitFor(() => expect(x.calls).toContain("access m1 read true"));
    fireEvent.click(await within(dlg).findByRole("button", { name: "Memory" }));
    await waitFor(() => expect(x.calls).toContain("mode m1 memory"));
    await waitFor(() => expect(screen.getByTestId("brain-cell")).toHaveTextContent("Memory"));
    expect(screen.queryByTestId("brain-intro")).toBeNull();
    expect(within(dlg).getByRole("status")).toHaveTextContent("Mode on laptop: Memory.");
    expect(cardsSaid()).toContain("laptop updated. Mode: Memory. It takes effect at its next session.");
    fireEvent.click(within(within(dlg).getByRole("group", { name: "Brain on laptop" })).getByRole("button", { name: "Off" }));
    await waitFor(() => expect(x.calls).toContain("on m1 false"));
    await waitFor(() => expect(cardsSaid()).toContain("laptop updated. Its agents no longer use the brain, and its folders stop syncing."));
    // Off keeps Memory, and the reason sits under the control as a block.
    await waitFor(() => expect(within(dlg).getByRole("button", { name: "Memory", pressed: true })).toBeDisabled());
    expect(dlg.querySelector(".mm-dd")).toHaveTextContent("Turn Brain on first.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Read" }));
    await waitFor(() => expect(within(dlg).getByRole("button", { name: "Memory", pressed: true })).toBeEnabled());
  });
  it("does not offer Memory on a machine that allows only Sync, and says how to change the machine, the command in mono", async () => {
    const sessions = [{ harness: "opencode", machine: { id: "m1" } }];
    render(<Page a={api({ ...base, reporters: [{ ...laptop, option: "sync", mode: "memory", on: true, effective: "sync" }] }).a} sessions={sessions} />);
    const dlg = await openWindow();
    expect(within(dlg).getByRole("button", { name: "Memory" })).toBeDisabled();
    expect(dlg).toHaveTextContent("Sessions there do Sync. You chose Memory, and this machine allows only Sync.");
    expect(dlg.querySelector(".warnbar .mono")).toHaveTextContent("PODIUM_BRAIN=memory");
    expect(dlg).toHaveTextContent("Memory is not allowed there.");
  });
  it("locks the switches and says why when the machine has not allowed the brain, or the Admin turned it off", async () => {
    const { unmount } = render(<Page a={api({ ...base, reporters: [{ ...laptop, option: "off" }] }).a} />);
    let dlg = await openWindow();
    expect(dlg).toHaveTextContent("This machine has not allowed the brain.");
    expect(within(dlg).getByRole("button", { name: "Read" })).toBeDisabled();
    unmount();
    render(<Page a={api({ ...base, on: false, reporters: [{ ...laptop, mode: "memory", on: true, effective: "off" }] }).a} adminOn={false} />);
    dlg = await openWindow();
    expect(dlg).toHaveTextContent("Your Admin has turned the brain off. Nothing is deleted, and your choices are kept.");
    expect(within(dlg).getByRole("button", { name: "Memory", pressed: true })).toBeDisabled();
  });
  it("says when a machine has not said what it allows", async () => {
    render(<Page a={api({ ...base, reporters: [{ ...laptop, option: null }] }).a} />);
    expect(await openWindow()).toHaveTextContent("This machine has not said what it allows yet.");
  });
  it("puts the change back and says so when it was not saved", async () => {
    render(<Page a={api(base, true).a} />);
    fireEvent.click(within(await openWindow()).getByRole("button", { name: "Read" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: The server said no. Nothing changed.");
  });
  it("opened before the first read has answered, waits for it and then shows the window, rather than closing itself", async () => {
    const { a } = api(base);
    let answer: (d: BrainAccess) => void = () => undefined;
    a.access = vi.fn(() => new Promise<BrainAccess>((resolve) => (answer = resolve)));
    // My reporters draws the Memories button from its own list of reporters, so a person can press it before the brain's read is back.
    render(<Page a={a} tab="set" />);
    expect(screen.queryByRole("dialog", { name: /Memories on laptop/ })).toBeNull();
    await act(async () => answer(base));
    expect(await screen.findByRole("dialog", { name: /Memories on laptop/ })).toBeInTheDocument();
  });

  it("closes itself when the machine it is about is gone from a read", async () => {
    const { a } = api(base);
    const { rerender } = render(<Page a={a} />);
    await openWindow();
    a.access = vi.fn(async () => ({ ...base, reporters: [] }));
    rerender(<Page a={a} rev={1} />);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Memories on laptop/ })).toBeNull());
  });

  it("closes with Close and puts the focus back on the button that opened it", async () => {
    render(<Page a={api(base).a} />);
    const opener = await screen.findByRole("button", { name: "Memories on laptop" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(within(await screen.findByRole("dialog", { name: /Memories on laptop/ })).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Memories on laptop/ })).toBeNull());
    expect(opener).toHaveFocus();
  });

  it("says in one sentence, and draws no rows, in each tab that has nothing behind it yet", async () => {
    render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, option: "memory", mode: "memory", effective: "memory" }] }).a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    const dlg = await openWindow();
    const panel = () => dlg.querySelector("#brain-panel")!;
    fireEvent.click(within(dlg).getByRole("tab", { name: "Status" }));
    expect(panel()).toHaveTextContent("The connection, the offline copy and what waits to be sent are shown here once sessions use the brain.");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Folders" }));
    expect(panel()).toHaveTextContent("Memory mode does not sync folders.");
    fireEvent.click(within(dlg).getByRole("tab", { name: "No git remote" }));
    expect(panel()).toHaveTextContent("A directory with no git remote has no project, so agents working there get only your Global memories.");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Harness memory" }));
    expect(panel()).toHaveTextContent("Turn the harness's own memory off so there is one memory, not two. You do that on the machine.");
    for (const t of ["Status", "Folders", "Harness memory"]) {
      fireEvent.click(within(dlg).getByRole("tab", { name: t }));
      expect(panel().querySelectorAll("table, li")).toHaveLength(0);
    }
  });
  it("says why no folder syncs, as the mockup does", async () => {
    const why = async (r: Partial<BrainReporter>, adminOn = true, sessions: { harness?: string; machine?: { id: string } }[] = []) => {
      const { unmount } = render(<Page a={api({ ...base, on: adminOn, reporters: [{ ...laptop, ...r }] }).a} adminOn={adminOn} sessions={sessions} />);
      const dlg = await openWindow();
      fireEvent.click(within(dlg).getByRole("tab", { name: "Folders" }));
      const text = dlg.querySelector("#brain-panel .mm-what")!.textContent;
      unmount();
      return text;
    };
    expect(await why({ on: true }, true, [{ harness: "opencode", machine: { id: "m1" } }])).toBe("OpenCode has no memory folder, so there is nothing to sync on this machine.");
    expect(await why({ on: true }, false)).toBe("No folder syncs while the brain is turned off for this server.");
    expect(await why({ option: "off" })).toBe("No folder syncs until this machine allows the brain.");
    expect(await why({ on: false })).toBe("Brain is off on this machine, so no folder syncs.");
  });
  it("says why there is no status, and that only memory mode replaces the harness's own memory", async () => {
    render(<Page a={api(base).a} />);
    const dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: "Status" }));
    expect(dlg.querySelector("#brain-panel")).toHaveTextContent("The brain is off on this machine, so there is no connection or offline copy to show.");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Harness memory" }));
    expect(dlg.querySelector("#brain-panel")).toHaveTextContent("Only memory mode replaces the harness's own memory, and sessions on this machine do not use it.");
  });

  it("offers Off, Read and Read and write, says what each does in the mockup's words, and sends the access alone while the brain is on (#1401)", async () => {
    const x = api({ ...base, reporters: [{ ...laptop, on: true, access: "read", effective: "sync" }] });
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    const brain = within(dlg).getByRole("group", { name: "Brain on laptop" });
    expect(within(brain).getAllByRole("button").map((b) => b.textContent)).toEqual(["Off", "Read", "Read and write"]);
    expect(within(brain).getByRole("button", { name: "Read", pressed: true })).toBeInTheDocument();
    expect(dlg).toHaveTextContent("Agents search and open your memories and the project's. They cannot save, vote or ask for a change.");
    fireEvent.click(within(brain).getByRole("button", { name: "Read and write" }));
    await waitFor(() => expect(x.calls).toContain("access m1 readwrite false"));
    await waitFor(() => expect(within(brain).getByRole("button", { name: "Read and write", pressed: true })).toBeInTheDocument());
    expect(dlg).toHaveTextContent("Agents search, open and save your memories, vote and flag, and ask maintainers to change project memories.");
    expect(within(dlg).getByRole("status")).toHaveTextContent("Brain on laptop: Read and write.");
    expect(cardsSaid()).toContain("laptop updated. Brain: read and write. It takes effect at its next session.");
    // Off keeps the access chosen, and choosing one again turns the brain on in the same call.
    fireEvent.click(within(brain).getByRole("button", { name: "Off" }));
    await waitFor(() => expect(x.calls).toContain("on m1 false"));
    await waitFor(() => expect(within(brain).getByRole("button", { name: "Off", pressed: true })).toBeInTheDocument());
    fireEvent.click(within(brain).getByRole("button", { name: "Read and write" }));
    await waitFor(() => expect(x.calls).toContain("access m1 readwrite true"));
  });
  it("asks before it turns the sync of memory folders on, says what is written and that the harness may load it, and answers Esc and Cancel with no change (#1411)", async () => {
    const x = api({ ...base, reporters: [{ ...laptop, on: true, effective: "sync" }] });
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    const row = within(dlg).getByRole("group", { name: "Sync its memory folders, on laptop" });
    expect(within(row).getAllByRole("button").map((b) => b.textContent)).toEqual(["Off", "Pull", "Both ways"]);
    expect(within(row).getByRole("button", { name: "Off", pressed: true })).toBeInTheDocument();
    expect(dlg).toHaveTextContent("No memory file is read or written.");
    fireEvent.click(within(row).getByRole("button", { name: "Pull" }));
    const ask = within(dlg).getByTestId("sync-ask");
    expect(ask).toHaveTextContent("Sync laptop's memory folders from the brain?");
    expect(ask).toHaveTextContent("where the harness may load them into every session. It never uploads a file. The first sync of each folder waits for you in Import.");
    expect(x.calls).toEqual([]);
    // The safe answer has the focus when the question opens.
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    // Esc answers the question and leaves the window open.
    fireEvent.keyDown(ask, { key: "Escape" });
    expect(within(dlg).queryByTestId("sync-ask")).toBeNull();
    expect(screen.getByRole("dialog", { name: /Memories on laptop/ })).toBeInTheDocument();
    fireEvent.click(within(row).getByRole("button", { name: "Both ways" }));
    expect(within(dlg).getByTestId("sync-ask")).toHaveTextContent("Sync laptop's memory folders both ways?");
    expect(within(dlg).getByTestId("sync-ask")).toHaveTextContent("a sync that would delete a lot stops in Paused syncs");
    fireEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    expect(x.calls).toEqual([]);
    fireEvent.click(within(row).getByRole("button", { name: "Both ways" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => expect(x.calls).toEqual(["sync m1 both"]));
    await waitFor(() => expect(within(row).getByRole("button", { name: "Both ways", pressed: true })).toBeInTheDocument());
    expect(dlg).toHaveTextContent("the folders' own changes and deletes are uploaded");
    expect(within(dlg).getByRole("status")).toHaveTextContent("Sync: both ways.");
    // Off needs no question, and says that files already there stay.
    fireEvent.click(within(row).getByRole("button", { name: "Off" }));
    await waitFor(() => expect(x.calls).toContain("sync m1 off"));
    expect(within(dlg).getByRole("status")).toHaveTextContent("Its folders stop syncing. Files already there stay.");
  });
  it("keeps the sync row still while the brain is off or in Memory mode, and offers no folder sync on OpenCode alone (#1411)", async () => {
    const off = api(base);
    const { unmount } = render(<Page a={off.a} />);
    let dlg = await openWindow();
    let row = within(dlg).getByRole("group", { name: "Sync its memory folders, on laptop" });
    expect(within(row).getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)).toBe(true);
    unmount();
    const mem = api({ ...base, reporters: [{ ...laptop, on: true, mode: "memory", syncDirection: "both", effective: "memory" }] });
    const second = render(<Page a={mem.a} />);
    dlg = await openWindow();
    row = within(dlg).getByRole("group", { name: "Sync its memory folders, on laptop" });
    expect(within(row).getByRole("button", { name: "Off", pressed: true })).toBeInTheDocument();
    expect(dlg).toHaveTextContent("Memory mode does not sync.");
    second.unmount();
    const oc = api({ ...base, reporters: [{ ...laptop, on: true, effective: "sync" }] });
    render(<Page a={oc.a} sessions={[{ harness: "opencode", machine: { id: "m1" } }]} />);
    dlg = await openWindow();
    row = within(dlg).getByRole("group", { name: "Sync its memory folders, on laptop" });
    expect((within(row).getByRole("button", { name: "Pull" }) as HTMLButtonElement).disabled).toBe(true);
    expect(dlg).toHaveTextContent("OpenCode has no memory folder.");
  });
  it.each([
    ["no session is known", []],
    ["only a Claude Code session is live", [{ harness: "claude-code", machine: { id: "m1" } }]],
  ])("takes the harness from the reporter itself in the window when %s: no folder sync, no folders read, OpenCode in the subtitle (#1740)", async (_when, sessions) => {
    const sync = syncApiOf([{}]);
    const oc = api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "both", effective: "sync", harness: "opencode" }] });
    render(<Page a={oc.a} sessions={sessions} sync={sync} />);
    const dlg = await openWindow();
    const row = within(dlg).getByRole("group", { name: "Sync its memory folders, on laptop" });
    expect(within(row).getByRole("button", { name: "Pull" })).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Both ways" })).toBeDisabled();
    expect(dlg).toHaveTextContent("OpenCode has no memory folder.");
    expect(dlg).toHaveTextContent("macOS, OpenCode");
    expect(dlg).not.toHaveTextContent("Claude Code");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Folders" }));
    expect(dlg.querySelector("#brain-panel")).toHaveTextContent("OpenCode has no memory folder, so there is nothing to sync on this machine.");
    expect(sync.folders).not.toHaveBeenCalled();
  });
  const syncApiOf = (rows: Partial<SyncFolder>[]) =>
    ({
      folders: vi.fn(async () => ({ ok: true as const, projects: [{ id: 3, name: "podium" }], folders: rows.map((o, i) => ({ reporterKey: "m1", machine: "laptop", harness: "claude-code", folderId: `f${i}`, label: `The folder ${i}`, files: 3, state: "ok", projectId: 3, projectName: "podium", named: false, includeGlobal: false, pinnedOnly: false, lastSynced: null, index: { all: { files: 3, bytes: 900 }, pinned: { files: 0, bytes: 0 } }, relinkTo: [], ...o })) })),
      setFolder: vi.fn(async () => ({ ok: true as const })),
      relink: vi.fn(async () => ({ ok: true as const, folderId: "f1" })),
    }) as unknown as SyncApi;
  const memory = { ...base, reporters: [{ ...laptop, on: true, option: "memory", mode: "memory", effective: "memory", access: "readwrite" } as BrainReporter] };
  it("lists the machine's folders in the Folders tab once its sync is on, and says it is off when the direction is", async () => {
    const sync = syncApiOf([{}, {}]);
    const on = render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "both", effective: "sync" }] }).a} sync={sync} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    fireEvent.click(within(await openWindow()).getByRole("tab", { name: "Folders" }));
    expect(await screen.findByTestId("folders")).toBeInTheDocument();
    expect(sync.folders).toHaveBeenCalled();
    on.unmount();
    render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "off", effective: "sync" }] }).a} sync={sync} />);
    fireEvent.click(within(await openWindow()).getByRole("tab", { name: "Folders" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Sync its memory folders is Off on the Settings tab, so no memory file is read or written.");
  });
  it("counts on the Folders tab the folders that wait for the person, with no count when none does or when no folder syncs (#1682)", async () => {
    const a = api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "both", effective: "sync" }] }).a;
    const first = render(<Page a={a} sync={syncApiOf([{ state: "moved" }, { state: "first" }, {}, { state: "paused" }])} />);
    const dlg = await openWindow();
    await waitFor(() => expect(within(dlg).getByRole("tab", { name: /^Folders\s?2$/ })).toBeInTheDocument());
    fireEvent.click(within(dlg).getByRole("tab", { name: /^Folders\s?2$/ }));
    await screen.findByTestId("folders");
    // one row: no pager (mockup draws it only for a list longer than its smallest page)
    expect(within(screen.getByRole("dialog")).queryByText(/^Showing /)).toBeNull();
    first.unmount();
    const none = render(<Page a={a} sync={syncApiOf([{}, { state: "paused" }])} />);
    const d2 = await openWindow();
    expect(within(d2).getByRole("tab", { name: "Folders" })).toBeInTheDocument();
    none.unmount();
    const off = render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "off", effective: "sync" }] }).a} sync={syncApiOf([{ state: "moved" }])} />);
    expect(within(await openWindow()).getByRole("tab", { name: "Folders" })).toBeInTheDocument();
    off.unmount();
  });
  it("shows the pager once the folders run past the smallest page (#1682)", async () => {
    const rows = Array.from({ length: 26 }, () => ({}));
    render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "both", effective: "sync" }] }).a} sync={syncApiOf(rows)} />);
    fireEvent.click(within(await openWindow()).getByRole("tab", { name: "Folders" }));
    expect(await within(screen.getByRole("dialog")).findByText("Showing 1 to 25 of 26")).toBeInTheDocument();
  });
  it("answers Esc to a question in the Folders tab before it closes the window", async () => {
    const sync = syncApiOf([{ state: "moved" }]);
    render(<Page a={api({ ...base, reporters: [{ ...laptop, on: true, syncDirection: "pull", effective: "sync" }] }).a} sync={sync} />);
    const dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: /^Folders/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Re-link…" }));
    expect(screen.getByTestId("relink-ask")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("relink-ask")).toBeNull());
    expect(screen.getByRole("dialog", { name: /Memories on laptop/ })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Memories on laptop/ })).toBeNull());
  });
  it("offers the one-time import of the machine's memory files in memory mode, asks first, and waits for the machine's next session (#1411)", async () => {
    const x = api(memory);
    render(<Page a={x.a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    const dlg = await openWindow();
    // Settings says what is left to do, and opens the tab that has it.
    expect(within(dlg).getByTestId("memory-left-to-do")).toHaveTextContent("Turn the harness's own memory off on the machine. Bring its memory files in once, if you want them.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Open Harness memory" }));
    const offer = await screen.findByTestId("import-offer");
    expect(offer).toHaveTextContent("Bring this machine's memory files into the brain?");
    expect(offer).toHaveTextContent("nothing goes up until you approve. The files stay where they are.");
    fireEvent.click(within(offer).getByRole("button", { name: "Import once…" }));
    expect(screen.getByTestId("import-offer")).toHaveTextContent("Import laptop's memory files once?");
    expect(screen.getByTestId("import-offer")).toHaveTextContent("Nothing is written to the machine.");
    expect(within(screen.getByTestId("import-offer")).getByRole("button", { name: "Cancel" })).toHaveFocus();
    fireEvent.click(within(screen.getByTestId("import-offer")).getByRole("button", { name: "Cancel" }));
    expect(x.calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Import once…" }));
    fireEvent.click(screen.getByRole("button", { name: "List the files" }));
    await waitFor(() => expect(x.calls).toContain("import m1 true"));
    const asked = await screen.findByTestId("import-asked");
    expect(asked).toHaveTextContent("The machine will list its memory files");
    expect(screen.getByRole("dialog")).toHaveTextContent("Asked laptop to list its memory files.");
    fireEvent.click(within(asked).getByRole("button", { name: "Take the ask back" }));
    await waitFor(() => expect(x.calls).toContain("import m1 false"));
    expect(await screen.findByTestId("import-offer")).toBeInTheDocument();
    // Settings says the ask is waiting while it is.
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Skipped. You can bring this machine's memory files in later from here.");
  });
  it("keeps the import offer off until Brain is Read and write, and says OpenCode has no memory files to bring in", async () => {
    const read = render(<Page a={api({ ...memory, reporters: [{ ...memory.reporters[0]!, access: "read" }] }).a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    fireEvent.click(within(await openWindow()).getByRole("tab", { name: "Harness memory" }));
    const offer = await screen.findByTestId("import-offer");
    expect(within(offer).getByRole("button", { name: "Import once…" })).toBeDisabled();
    expect(offer).toHaveTextContent("Needs Brain: Read and write.");
    read.unmount();
    render(<Page a={api(memory).a} sessions={[{ harness: "opencode", machine: { id: "m1" } }]} />);
    fireEvent.click(within(await openWindow()).getByRole("tab", { name: "Harness memory" }));
    expect(await screen.findByText("OpenCode has no memory files, so there is nothing on this machine to bring in.")).toBeInTheDocument();
    expect(screen.queryByTestId("import-offer")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.queryByTestId("memory-left-to-do")).toBeNull();
  });
  it("says in Settings that the ask is waiting", async () => {
    render(<Page a={api({ ...memory, reporters: [{ ...memory.reporters[0]!, importAsked: true }] }).a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    await openWindow();
    expect(await screen.findByTestId("memory-left-to-do")).toHaveTextContent("You asked it to list its memory files, which show in My memories > Import after its next session.");
  });
  it("shows the Maintainer tab's switches only for Read and write (#1401)", async () => {
    const reporter = { ...laptop, on: true, mode: "sync" as const, effective: "sync" as const };
    const x = api({ ...base, reporters: [{ ...reporter, access: "read", canWrite: false }], projects: [{ id: 7, name: "shop" }] });
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(within(dlg).getByRole("switch", { name: /shop/ })).toBeDisabled();
    expect(dlg).toHaveTextContent("Needs Brain: Read and write on this machine.");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Settings" }));
    fireEvent.click(within(dlg).getByRole("button", { name: "Read and write" }));
    await waitFor(() => expect(x.calls).toContain("access m1 readwrite false"));
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    await waitFor(() => expect(within(dlg).getByRole("switch", { name: /shop/ })).toBeEnabled());
    expect(dlg).not.toHaveTextContent("Needs Brain: Read and write");
  });
  it("works out Read and write from the new on and mode while the server has not answered, so a brain that was Off does not show the old warning (#1401)", async () => {
    const x = api({ ...base, reporters: [{ ...laptop, on: false, mode: "sync", access: "read", effective: "off", canWrite: false }], projects: [{ id: 7, name: "shop" }] });
    x.a.setAccess = vi.fn(() => new Promise<never>(() => undefined));
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("button", { name: "Read and write" }));
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(within(dlg).getByRole("switch", { name: /shop/ })).toBeEnabled();
    expect(dlg).not.toHaveTextContent("Needs Brain: Read and write");
  });
  it("offers a maintainer a switch for each project, off until they turn it on, and says which projects they do not maintain", async () => {
    const x = api({ ...base, reporters: [{ ...laptop, on: true, mode: "sync", access: "readwrite", effective: "sync", canWrite: true }], projects: [{ id: 7, name: "shop" }], others: ["docs"] });
    render(<Page a={x.a} />);
    const dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    const sw = within(dlg).getByRole("switch", { name: "Agent may act as maintainer of shop on laptop" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(dlg).toHaveTextContent("Off by default. Where on, agents on this machine change that project's memories at once and decide other people's requests, never one from your own sessions.");
    expect(dlg).toHaveTextContent("You are not a maintainer of docs, so there is nothing to allow there.");
    fireEvent.click(sw);
    await waitFor(() => expect(x.calls).toContain("agent m1 7 true"));
    await waitFor(() => expect(within(dlg).getByRole("switch", { name: /shop/ })).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(within(dlg).getByRole("switch", { name: /shop/ }));
    await waitFor(() => expect(x.calls).toContain("agent m1 7 false"));
  });
  it("keeps the switches still while the brain is off for the machine, and says nothing to allow for someone who maintains nothing", async () => {
    const { unmount } = render(<Page a={api({ ...base, projects: [{ id: 7, name: "shop" }] }).a} />);
    let dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(within(dlg).getByRole("switch", { name: /shop/ })).toBeDisabled();
    expect(dlg).toHaveTextContent("Needs Brain: Read and write on this machine. What you chose here is kept.");
    unmount();
    render(<Page a={api(base).a} />);
    dlg = await openWindow();
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(dlg).toHaveTextContent("You are not a maintainer of any project, so there is nothing to allow.");
  });
});

describe("what Memory mode says it does (#1430)", () => {
  const memoryOn: BrainAccess = { ...base, reporters: [{ ...laptop, on: true, mode: "memory", effective: "memory" }] };
  const sentences = "Names and descriptions load when a session starts, up to about 25 KB. Every prompt is searched and up to 5 matches attached; the search text is kept 30 days, for you only. A dated copy covers outages.";

  it("says what Claude Code does, with the limits the reporter uses, and the hint about what agents see", async () => {
    render(<Page a={api(memoryOn).a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    const dlg = await openWindow();
    expect(dlg).toHaveTextContent(`The brain is the harness's memory. ${sentences}`);
    expect(dlg).toHaveTextContent("Agents see your memories of the project being worked on, your Global memories, and the project's memories if you are a member.");
  });

  it("says the same for OpenCode, alone or beside Claude Code, because it does all of it too (#1431)", async () => {
    for (const sessions of [[{ harness: "opencode", machine: { id: "m1" } }], [{ harness: "claude-code", machine: { id: "m1" } }, { harness: "opencode", machine: { id: "m1" } }]]) {
      const { unmount } = render(<Page a={api(memoryOn).a} sessions={sessions} />);
      const dlg = await openWindow();
      expect(dlg).toHaveTextContent(`The brain is the harness's memory. ${sentences}`);
      unmount();
    }
  });

  it("says only that the brain is the harness's memory while no harness is known yet", async () => {
    render(<Page a={api(memoryOn).a} sessions={[]} />);
    const dlg = await openWindow();
    expect(dlg).toHaveTextContent("The brain is the harness's memory.");
    expect(dlg).not.toHaveTextContent("load when a session starts");
  });

  it("leaves Sync's words as they are, and says what agents see in Sync too, but not while the brain is off or locked (#1682)", async () => {
    const sync: BrainAccess = { ...base, reporters: [{ ...laptop, on: true, mode: "sync", effective: "sync" }] };
    const { unmount } = render(<Page a={api(sync).a} sessions={[{ harness: "claude-code", machine: { id: "m1" } }]} />);
    let dlg = await openWindow();
    expect(dlg).toHaveTextContent("Agents ask for memories with a tool. The harness keeps its own memory.");
    expect(dlg).not.toHaveTextContent("load when a session starts");
    // the mockup draws the line under the switches whenever the brain is on and allowed, in Sync as in Memory
    expect(dlg).toHaveTextContent("Agents see your memories of the project being worked on, your Global memories, and the project's memories if you are a member.");
    unmount();
    render(<Page a={api(base).a} />);
    dlg = await openWindow();
    expect(dlg).not.toHaveTextContent("Agents see your memories");
  });
});

describe("memoryModeWords", () => {
  it("reads its numbers from the reporter's limits", () => {
    expect(memoryModeWords(["claude-code"])).toContain(`up to about ${MEMORY_MODE_LIMITS.loadChars / 1000} KB`);
    expect(memoryModeWords(["claude-code"])).toContain(`up to ${MEMORY_MODE_LIMITS.matches} matches`);
    expect(memoryModeWords(["claude-code"])).toContain(`kept ${MEMORY_MODE_LIMITS.queryDays} days`);
  });
});
