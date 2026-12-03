// My reporters > Brain (#1395): the mode of each reporter, what sessions do with it, and a maintainer's permission for their agents.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrainSwitches, whyNot } from "./BrainSwitches";
import type { BrainAccess, BrainReporter, BrainSwitchesApi } from "./respondApi";

afterEach(() => cleanup());

const laptop: BrainReporter = { key: "m1", machine: "laptop", os: "macOS", version: "1.8.0", option: "sync", mode: "off", effective: "off" };

function api(initial: BrainAccess, fail = false) {
  let data = initial;
  const calls: string[] = [];
  const a: BrainSwitchesApi = {
    access: vi.fn(async () => data),
    setMode: vi.fn(async (key, mode) => {
      calls.push(`mode ${key} ${mode}`);
      if (fail) throw new Error("The server said no");
      data = { ...data, reporters: data.reporters.map((r) => (r.key === key ? { ...r, mode, effective: data.on && r.option ? (r.option === "sync" || mode === "sync" ? (mode === "off" ? "off" : "sync") : mode) : "off" } : r)) };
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
const base: BrainAccess = { on: true, reporters: [laptop], projects: [], agents: [] };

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

describe("the brain's switches on My reporters", () => {
  it("shows nothing while the page is not asking", () => {
    const { container } = render(<BrainSwitches api={api(base).a} on={false} brainOn />);
    expect(container).toBeEmptyDOMElement();
  });

  it("starts every reporter off, shows what the machine allows, and sets a mode", async () => {
    const x = api(base);
    render(<BrainSwitches api={x.a} on brainOn />);
    await screen.findByTestId("brain-row");
    expect(screen.getByTestId("brain-option")).toHaveTextContent("Sync");
    expect(screen.getByTestId("brain-effective")).toHaveTextContent("Off");
    expect(screen.getByRole("radio", { name: "Off" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Memory" }));
    await waitFor(() => expect(x.calls).toContain("mode m1 memory"));
    // A mode above the machine's option runs as the option: the lower of the two.
    await waitFor(() => expect(screen.getByTestId("brain-effective")).toHaveTextContent("Sync"));
    expect(screen.getByTestId("brain-effective")).toHaveTextContent("This machine allows only Sync.");
    expect(screen.getByRole("status")).toHaveTextContent("Brain on laptop: Memory.");
  });

  it("says the Admin turned the brain off, keeps the choice, and says sessions do nothing", async () => {
    render(<BrainSwitches api={api({ ...base, on: false, reporters: [{ ...laptop, mode: "memory", effective: "off" }] }).a} on brainOn={false} />);
    expect(await screen.findByTestId("brain-admin-off")).toHaveTextContent("Your Admin has turned the brain off.");
    expect(screen.getByRole("radio", { name: "Memory" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("brain-effective")).toHaveTextContent("Off");
  });

  it("puts the change back and says so when it was not saved", async () => {
    render(<BrainSwitches api={api(base, true).a} on brainOn />);
    await screen.findByTestId("brain-row");
    fireEvent.click(screen.getByRole("radio", { name: "Sync" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not save the change: The server said no. Nothing changed.");
  });

  it("says when a machine has not reported, and shows a reporter that is too old as not having said", async () => {
    const { a } = api({ ...base, reporters: [{ ...laptop, option: null }] });
    render(<BrainSwitches api={a} on brainOn />);
    expect(await screen.findByTestId("brain-option")).toHaveTextContent("Not said");
  });

  it("offers a maintainer a switch for each project and machine, off until they turn it on", async () => {
    const x = api({ ...base, projects: [{ id: 7, name: "shop" }] });
    render(<BrainSwitches api={x.a} on brainOn />);
    const sw = await screen.findByRole("switch", { name: /Agents on laptop may act as maintainer in shop:/ });
    expect(sw).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sw);
    await waitFor(() => expect(x.calls).toContain("agent m1 7 true"));
    await waitFor(() => expect(screen.getByRole("switch", { name: /shop/ })).toHaveAttribute("aria-checked", "true"));
    fireEvent.click(screen.getByRole("switch", { name: /shop/ }));
    await waitFor(() => expect(x.calls).toContain("agent m1 7 false"));
  });

  it("offers no maintainer switch to someone who maintains nothing", async () => {
    render(<BrainSwitches api={api(base).a} on brainOn />);
    await screen.findByTestId("brain-table");
    expect(screen.queryByTestId("brain-agents")).toBeNull();
  });

  it("says why when it cannot be read, and that a person with no reporter has none yet", async () => {
    const down: BrainSwitchesApi = { ...api(base).a, access: vi.fn(async () => { throw new Error("offline"); }) };
    render(<BrainSwitches api={down} on brainOn />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the brain's switches: offline.");
    cleanup();
    render(<BrainSwitches api={api({ ...base, reporters: [] }).a} on brainOn />);
    expect(await screen.findByText(/A machine shows here once it reports with your name/)).toBeInTheDocument();
  });
});
