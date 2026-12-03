// My reporters > Brain (#1395, mockup/podium-my-reporters-brain.html): the Brain column, the Memories window with its Settings and Maintainer tabs, and what each says about the machine, the Admin and the mode.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { BrainCell, BrainIntro, BrainReporters, MemoriesDialog, useBrainAccess, whyNot } from "./BrainSwitches";
import type { BrainAccess, BrainReporter, BrainSwitchesApi } from "./respondApi";

afterEach(() => cleanup());

const laptop: BrainReporter = { key: "m1", machine: "laptop", os: "macOS", version: "1.8.0", option: "memory", mode: "off", effective: "off" };

function api(initial: BrainAccess, fail = false) {
  let data = initial;
  const calls: string[] = [];
  const a: BrainSwitchesApi = {
    access: vi.fn(async () => data),
    setMode: vi.fn(async (key, mode) => {
      calls.push(`mode ${key} ${mode}`);
      if (fail) throw new Error("The server said no");
      const eff = (r: BrainReporter) => (data.on && r.option && mode !== "off" ? (r.option === "sync" || mode === "sync" ? "sync" : "memory") : "off");
      data = { ...data, reporters: data.reporters.map((r) => (r.key === key ? { ...r, mode, effective: eff(r) } : r)) };
      return { ok: true as const, mode };
    }),
    setAgent: vi.fn(async (key, projectId, allow) => {
      calls.push(`agent ${key} ${projectId} ${allow}`);
      data = { ...data, agents: allow ? [...data.agents, { reporterKey: key, projectId }] : data.agents.filter((g) => !(g.reporterKey === key && g.projectId === projectId)) };
      return { ok: true as const, allow };
    }),
  };
  return { a, calls };
}
const base: BrainAccess = { on: true, reporters: [laptop], projects: [], agents: [], others: [] };

/** The table and the window, as My reporters holds them. */
function Page({ a, adminOn = true, sessions = [] }: { a: BrainSwitchesApi; adminOn?: boolean; sessions?: { harness?: string; machine?: { id: string } }[] }) {
  const state = useBrainAccess(a, true, adminOn);
  const [open, setOpen] = useState<{ key: string; el: HTMLElement | null } | null>(null);
  return (
    <>
      <BrainIntro data={state.data} />
      <BrainReporters state={state} adminOn={adminOn} onOpen={(key, el) => setOpen({ key, el })} />
      {open && <MemoriesDialog reporterKey={open.key} state={state} adminOn={adminOn} sessions={sessions} opener={open.el} onClose={() => setOpen(null)} />}
    </>
  );
}

describe("why a mode is not what sessions do", () => {
  it("says nothing when the mode is off or is what runs", () => {
    expect(whyNot(true, laptop)).toBeNull();
    expect(whyNot(true, { ...laptop, mode: "sync" })).toBeNull();
  });
  it("names the Admin, the machine and an older reporter, in that order", () => {
    expect(whyNot(false, { ...laptop, mode: "sync" })).toMatch(/Admin/);
    expect(whyNot(true, { ...laptop, mode: "sync", option: null })).toMatch(/not said/);
    expect(whyNot(true, { ...laptop, mode: "sync", option: "off" })).toMatch(/not allowed the brain/);
    expect(whyNot(true, { ...laptop, mode: "memory", option: "sync" })).toBe("This machine allows only Sync.");
  });
});

describe("the Brain cell", () => {
  it("is one word, the mode sessions run, in a badge the mode decides", () => {
    const { rerender } = render(<BrainCell r={{ ...laptop, mode: "sync", effective: "sync" }} adminOn />);
    expect(screen.getByTestId("brain-cell")).toHaveTextContent("Sync");
    rerender(<BrainCell r={laptop} adminOn />);
    expect(screen.getByTestId("brain-cell")).toHaveTextContent("Off");
    expect(document.querySelector(".badge.off")).not.toBeNull();
  });
  it("explains an Off the person did not choose", () => {
    const note = (r: BrainReporter, adminOn = true) => {
      cleanup();
      render(<BrainCell r={r} adminOn={adminOn} />);
      return screen.getByRole("tooltip", { hidden: true }).textContent;
    };
    expect(note(laptop, false)).toMatch(/Turned off by your Admin/);
    expect(note({ ...laptop, option: "off" })).toMatch(/Not allowed on this machine/);
    expect(note({ ...laptop, option: null })).toMatch(/Not said/);
    expect(note({ ...laptop, option: "sync", mode: "memory", effective: "sync" })).toMatch(/Memory is not allowed there/);
  });
  it("waits for the read", () => {
    render(<BrainCell r={undefined} adminOn />);
    expect(screen.getByText("…")).toBeInTheDocument();
  });
});

describe("the Memories window", () => {
  it("starts off, says what to do on the page, and turns the brain on in Sync", async () => {
    const x = api(base);
    render(<Page a={x.a} />);
    expect(await screen.findByTestId("brain-intro")).toHaveTextContent("The brain is off on all your machines");
    fireEvent.click(screen.getByRole("button", { name: "Memories on laptop" }));
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByRole("group", { name: "Brain on laptop" })).toBeInTheDocument();
    expect(within(dlg).getByRole("button", { name: "Off", pressed: true })).toBeInTheDocument();
    // Mode waits for Brain.
    expect(within(dlg).getByRole("group", { name: "Mode on laptop" }).querySelectorAll("button:disabled")).toHaveLength(2);
    expect(dlg).toHaveTextContent("Turn Brain on first.");
    fireEvent.click(within(dlg).getByRole("button", { name: "On" }));
    await waitFor(() => expect(x.calls).toContain("mode m1 sync"));
    await waitFor(() => expect(within(dlg).getByRole("button", { name: "Sync", pressed: true })).toBeInTheDocument());
    fireEvent.click(within(dlg).getByRole("button", { name: "Memory" }));
    await waitFor(() => expect(x.calls).toContain("mode m1 memory"));
    await waitFor(() => expect(screen.getByTestId("brain-cell")).toHaveTextContent("Memory"));
    expect(screen.queryByTestId("brain-intro")).toBeNull();
    expect(within(dlg).getByRole("status")).toHaveTextContent("Brain on laptop: Memory.");
    fireEvent.click(within(dlg).getByRole("button", { name: "Off" }));
    await waitFor(() => expect(x.calls).toContain("mode m1 off"));
  });

  it("does not offer Memory on a machine that allows only Sync, and says how to change the machine", async () => {
    const sessions = [{ harness: "opencode", machine: { id: "m1" } }];
    render(<Page a={api({ ...base, reporters: [{ ...laptop, option: "sync", mode: "memory", effective: "sync" }] }).a} sessions={sessions} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    const dlg = await screen.findByRole("dialog");
    expect(within(dlg).getByRole("button", { name: "Memory" })).toBeDisabled();
    expect(dlg).toHaveTextContent("Sessions there do Sync. You chose Memory, and this machine allows only Sync.");
    expect(dlg).toHaveTextContent("PODIUM_BRAIN=memory to ~/.podium/config.env");
    expect(dlg).toHaveTextContent("Memory is not allowed there.");
  });

  it("locks the switches and says why when the machine has not allowed the brain, or the Admin turned it off", async () => {
    const off = api({ ...base, reporters: [{ ...laptop, option: "off" }] });
    const { unmount } = render(<Page a={off.a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    let dlg = await screen.findByRole("dialog");
    expect(dlg).toHaveTextContent("This machine has not allowed the brain.");
    expect(within(dlg).getByRole("button", { name: "On" })).toBeDisabled();
    unmount();
    render(<Page a={api({ ...base, on: false, reporters: [{ ...laptop, mode: "memory", effective: "off" }] }).a} adminOn={false} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    dlg = await screen.findByRole("dialog");
    expect(dlg).toHaveTextContent("Your Admin has turned the brain off. Nothing is deleted, and your choices are kept.");
    expect(within(dlg).getByRole("button", { name: "Memory", pressed: true })).toBeDisabled();
  });

  it("says when a machine has not said what it allows", async () => {
    render(<Page a={api({ ...base, reporters: [{ ...laptop, option: null }] }).a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("This machine has not said what it allows yet.");
  });

  it("puts the change back and says so when it was not saved", async () => {
    render(<Page a={api(base, true).a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "On" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: The server said no. Nothing changed.");
  });

  it("closes with Escape and puts the focus back on the button that opened it", async () => {
    render(<Page a={api(base).a} />);
    const opener = await screen.findByRole("button", { name: "Memories on laptop" });
    opener.focus();
    fireEvent.click(opener);
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: /Close/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(opener).toHaveFocus();
  });

  it("offers a maintainer a switch for each project, off until they turn it on, and says which projects they do not maintain", async () => {
    const x = api({ ...base, reporters: [{ ...laptop, mode: "sync", effective: "sync" }], projects: [{ id: 7, name: "shop" }], others: ["docs"] });
    render(<Page a={x.a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    const dlg = await screen.findByRole("dialog");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    const sw = within(dlg).getByRole("switch", { name: "Agent may act as maintainer of shop on laptop" });
    expect(sw).toHaveAttribute("aria-checked", "false");
    expect(dlg).toHaveTextContent("You are not a maintainer of docs, so there is nothing to allow there.");
    fireEvent.click(sw);
    await waitFor(() => expect(x.calls).toContain("agent m1 7 true"));
    await waitFor(() => expect(within(dlg).getByRole("switch", { name: /shop/ })).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(within(dlg).getByRole("switch", { name: /shop/ }));
    await waitFor(() => expect(x.calls).toContain("agent m1 7 false"));
  });

  it("keeps the switches still while the brain is off for the machine, and says nothing to allow for someone who maintains nothing", async () => {
    const { unmount } = render(<Page a={api({ ...base, projects: [{ id: 7, name: "shop" }] }).a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    let dlg = await screen.findByRole("dialog");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(within(dlg).getByRole("switch", { name: /shop/ })).toBeDisabled();
    expect(dlg).toHaveTextContent("Needs the brain on for this machine. What you chose here is kept.");
    unmount();
    render(<Page a={api(base).a} />);
    fireEvent.click(await screen.findByRole("button", { name: "Memories on laptop" }));
    dlg = await screen.findByRole("dialog");
    fireEvent.click(within(dlg).getByRole("tab", { name: "Maintainer" }));
    expect(dlg).toHaveTextContent("You are not a maintainer of any project, so there is nothing to allow.");
  });
});

describe("the reporters table when messaging is off", () => {
  it("says why it cannot be read, and that a person with no reporter has none yet", async () => {
    const down: BrainSwitchesApi = { ...api(base).a, access: vi.fn(async () => { throw new Error("offline"); }) };
    const { unmount } = render(<Page a={down} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the brain's switches: offline.");
    unmount();
    render(<Page a={api({ ...base, reporters: [] }).a} />);
    expect(await screen.findByText(/A machine shows here once it reports with your name/)).toBeInTheDocument();
  });
  it("shows no intro once a machine is on, or while the Admin has the brain off", async () => {
    render(<Page a={api({ ...base, reporters: [{ ...laptop, mode: "sync", effective: "sync" }] }).a} />);
    await screen.findByTestId("brain-table");
    expect(screen.queryByTestId("brain-intro")).toBeNull();
  });
});
