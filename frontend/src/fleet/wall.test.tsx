import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, within, fireEvent, cleanup, act } from "@testing-library/react";
import { FleetView } from "./FleetApp";
import { GitLine } from "./components/Chips";
import { SessionCard, cardTitle } from "./components/SessionCard";
import { fleetReducer } from "./store";
import { makeAgent, makeKpis, makeSession } from "./fixtures";
import { atWall, stateFrom } from "./testState";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const CFG = { staleAfterMs: 15_000, dropAfterMs: 60_000, lingerMs: 8_000, detachedHideAfterMs: 60_000 };
const blow = (orch: number, agents: number, level: 0 | 1 | 2) => ({ orchestrator: orch, agents, total: orch + agents, level, loopsHit: 1, loopsTotal: 3, log: [] });

describe("rail and wall", () => {
  it("shows every live session in the rail and the wall, and new ones appear without reload", () => {
    const st = stateFrom({ sessions: [makeSession()] });
    const { rerender, container } = render(<FleetView state={st} />);
    expect(within(screen.getByRole("navigation", { name: "Orchestrators" })).getByText("api-refactor")).toBeInTheDocument();
    expect(container.querySelectorAll(".wall .card")).toHaveLength(1);
    const next = fleetReducer(st, { type: "session", view: makeSession({ id: "s2", name: "new-one" }) });
    rerender(<FleetView state={next} />);
    expect(container.querySelectorAll(".wall .card")).toHaveLength(2);
    const card = [...container.querySelectorAll(".wall .card")].find((c) => c.textContent?.includes("new-one"))!;
    expect(card.className).toContain("enter");
    const railItem = [...container.querySelectorAll(".rail .ritem")].find((c) => c.textContent?.includes("new-one"))!;
    expect(railItem.className).toContain("enter");
  });

  it("a removed session plays the leave animation in rail and wall", () => {
    const st = stateFrom({ sessions: [makeSession(), makeSession({ id: "s2", name: "two" })] });
    const removed = fleetReducer(st, { type: "removed", sessionId: "s2", reason: "done", at: Date.now() });
    const { container } = render(<FleetView state={removed} />);
    const card = [...container.querySelectorAll(".wall .card")].find((c) => c.textContent?.includes("two"))!;
    expect(card.className).toContain("leave");
    const item = [...container.querySelectorAll(".rail .ritem")].find((c) => c.textContent?.includes("two"))!;
    expect(item.className).toContain("leave");
  });

  it("sorting reorders both rail and wall; filters narrow the wall", () => {
    const st = stateFrom({
      sessions: [
        makeSession({ id: "a", name: "alpha", modelFamily: "sonnet" }),
        makeSession({ id: "b", name: "bravo", modelFamily: "fable", status: "waiting" }),
        makeSession({ id: "c", name: "charlie", modelFamily: "haiku", blowouts: blow(1, 0, 1) }),
      ],
    });
    const { container } = render(<FleetView state={st} />);
    const order = (sel: string) => [...container.querySelectorAll(sel)].map((e) => e.textContent?.match(/alpha|bravo|charlie/)?.[0]);
    fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "model" } });
    expect(order(".wall .card .nm")).toEqual(["bravo", "charlie", "alpha"]);
    expect(order(".rail .ritem .nm").slice(1)).toEqual(["bravo", "charlie", "alpha"]);
    fireEvent.click(screen.getByRole("button", { name: "Waiting" }));
    expect(order(".wall .card .nm")).toEqual(["bravo"]);
    fireEvent.click(screen.getByRole("button", { name: "Blowouts" }));
    expect(order(".wall .card .nm")).toEqual(["charlie"]);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByLabelText("Filter orchestrators"), { target: { value: "ALP" } });
    expect(order(".wall .card .nm")).toEqual(["alpha"]);
    expect(screen.getByText(/1 shown · 0 cleared today/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter orchestrators"), { target: { value: "zzz" } });
    expect(screen.getByText(/No orchestrators match/)).toBeInTheDocument();
  });

  it("shows an instruction, not a blank panel, when nothing reports", () => {
    render(<FleetView state={stateFrom({ sessions: [], events: [] })} />);
    expect(screen.getByText("No sessions are reporting.")).toBeInTheDocument();
    // It names the harnesses that can report, from the setup picker's list (#1359).
    expect(screen.getByText(/Start a session in an agentic harness that has podium-reporter: Claude Code or OpenCode\./)).toBeInTheDocument();
    expect(screen.getByText("claude --plugin-dir dist-dev/claudecode")).toBeInTheDocument();
    // The simulator reports with a person's reporter config now (#683), so the hint names it, not a bare run.
    expect(screen.getByText("npm run podium:sim -- --config <file>")).toBeInTheDocument();
  });
});

describe("git line", () => {
  it("worktree with ahead, behind and dirty", () => {
    const { container } = render(<GitLine git={{ branch: "refactor/x", detached: false, isWorktree: true, worktreePath: "/r/.claude/worktrees/x-wt", ahead: 7, behind: 2, dirty: 3 }} />);
    expect(container.textContent).toContain("refactor/x");
    expect(container.textContent).toContain("worktree · x-wt");
    expect(container.textContent).toContain("7 ahead");
    expect(container.textContent).toContain("2 behind");
    expect(container.textContent).toContain("3 modified");
  });
  it("main checkout, clean", () => {
    const { container } = render(<GitLine git={{ branch: "main", detached: false, isWorktree: false, worktreePath: null, ahead: 0, behind: 0, dirty: 0 }} />);
    expect(container.querySelector(".wt.no")?.textContent).toBe("main checkout");
    expect(container.textContent).toContain("clean");
    expect(container.textContent).not.toContain("ahead");
  });
  it("detached head", () => {
    const { container } = render(<GitLine git={{ branch: "1a2b3c4", detached: true, isWorktree: false, worktreePath: null, ahead: 0, behind: 0, dirty: 1 }} />);
    expect(container.textContent).toContain("1a2b3c4 (detached)");
  });
  it("a long branch name sits in its own truncating element and its tooltip carries the full name", () => {
    const branch = "chore/marketplace-description-and-name-fixes";
    const { container } = render(<GitLine git={{ branch, detached: false, isWorktree: true, worktreePath: "/r/.claude/worktrees/x", ahead: 1, behind: 2, dirty: 3 }} />);
    expect(container.querySelector(".br .brn")?.textContent).toBe(branch);
    expect(container.querySelector(".br")?.getAttribute("title")).toBe(`Branch: ${branch}`);
    expect(container.textContent).toContain("3 modified");
  });
  it("a detached head's tooltip still says so and carries the full value", () => {
    const { container } = render(<GitLine git={{ branch: "1a2b3c4", detached: true, isWorktree: false, worktreePath: null, ahead: 0, behind: 0, dirty: 0 }} />);
    expect(container.querySelector(".br")?.getAttribute("title")).toBe("Detached HEAD: 1a2b3c4");
  });
  it("git: null shows nothing", () => {
    const { container } = render(<GitLine git={null} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("session card", () => {
  const renderCard = (s = makeSession()) => render(<SessionCard s={s} now={2_000_000} config={CFG} entering={false} leaving={false} onOpen={() => {}} />);

  it("the project path's tooltip is the full path", () => {
    const project = "/Users/someone/dev/a/very/long/path/to/some/deeply-nested/project-folder";
    const { container } = renderCard(makeSession({ project }));
    expect(container.querySelector(".path")?.getAttribute("title")).toBe(project);
  });

  it("level 1: amber badge, no red edge, no sentence", () => {
    const { container } = renderCard(makeSession({ blowouts: blow(1, 0, 1) }));
    const badge = container.querySelector(".blow")!;
    expect(badge.className).not.toContain("l2");
    expect(container.querySelector(".card")!.className).not.toContain("risk");
    expect(container.textContent).not.toContain("Likely losing context");
  });

  // #805: Claude Code compacted the session on its own. The Comp pill says so without calling it a blowout.
  describe("the Comp pill", () => {
    it("is not there without an automatic compaction", () => {
      const { container } = renderCard(makeSession({ compactions: 0 }));
      expect(container.querySelector(".comp")).toBeNull();
    });

    it("shows in the Context cell with its words for a screen reader, and no blowout badge", () => {
      const { container } = renderCard(makeSession({ compactions: 1 }));
      const pill = container.querySelector(".z3 .ctx .k .comp")!;
      expect(pill).not.toBeNull();
      expect(pill.querySelector("svg")).not.toBeNull();
      expect(pill.textContent).toContain("Comp");
      expect(pill.textContent).toContain("Compacted automatically 1 time");
      expect(pill.getAttribute("title")).toBe("Claude Code compacted this session automatically 1 time");
      expect(pill.className).not.toContain("icon");
      expect(container.querySelector(".blow")).toBeNull();
    });

    it("names the session's own harness, so an OpenCode session never reads Claude Code (#1359)", () => {
      const { container } = renderCard(makeSession({ compactions: 2, harness: "opencode" }));
      const title = container.querySelector(".comp")!.getAttribute("title")!;
      expect(title).toBe("OpenCode compacted this session automatically 2 times");
      expect(title).not.toContain("Claude Code");
    });

    it("counts in the plural", () => {
      const { container } = renderCard(makeSession({ compactions: 3 }));
      expect(container.querySelector(".comp")!.getAttribute("title")).toBe("Claude Code compacted this session automatically 3 times");
    });

    it("beside the blowout badge, both show in the label row and the row may wrap, so neither is clipped", () => {
      const { container } = renderCard(makeSession({ compactions: 2, blowouts: blow(1, 0, 1) }));
      const k = container.querySelector(".z3 .ctx .k")!;
      expect(k.querySelector(".blow")).not.toBeNull();
      expect(k.querySelector(".comp")!.textContent).toContain("Comp");
    });
  });

  it("level 2: red badge and red edge; the sentence is the context readout's tooltip, not card text (#144)", () => {
    const { container } = renderCard(makeSession({ blowouts: blow(0, 2, 2) }));
    expect(container.querySelector(".blow")!.className).toContain("l2");
    expect(container.querySelector(".card")!.className).toContain("risk");
    expect(container.querySelector(".alert")).toBeNull();
    expect(container.textContent).not.toContain("Likely losing context");
    expect(container.querySelector(".z3 .ctx")!.getAttribute("title")).toContain("Context exceeded 2× (1 of 3 loops). Likely losing context");
  });

  it("agent strip: fork circle, done faded, failed outline, queued dashed, running blinks", () => {
    const { container } = renderCard(
      makeSession({
        agents: [
          makeAgent({ id: "f", kind: "fork", status: "running" }),
          makeAgent({ id: "d", status: "done" }),
          makeAgent({ id: "x", status: "failed" }),
          makeAgent({ id: "q", status: "queued" }),
        ],
      }),
    );
    const sq = [...container.querySelectorAll(".crew .a")].map((e) => e.className);
    expect(sq).toEqual(["a running fork", "a done", "a failed", "a queued"]);
    expect(container.querySelector(".crew")!.getAttribute("aria-label")).toBe("2 running, 1 done of 5 agents, the orchestrator included");
    expect(container.textContent).toContain("1 failed");
  });

  it("waiting and stale callouts", () => {
    const w = renderCard(makeSession({ status: "waiting", waitReason: "permission", waitNote: "Bash(npm run e2e)" }));
    expect(w.container.querySelector(".band")!.textContent).toBe("Waiting for your approval.");
    expect(w.container.textContent).not.toContain("Bash(npm run e2e)");
    cleanup();
    // A question arrives as a permission wait too; it reads as input everywhere (#68).
    const ask = renderCard(makeSession({ status: "waiting", waitReason: "permission", waitNote: 'AskUserQuestion([{"question":"Which?"}])' }));
    expect(ask.container.querySelector(".band")!.textContent).toBe("Waiting for your input.");
    cleanup();
    const q = renderCard(makeSession({ status: "waiting", waitReason: "input", waitNote: "Which branch should I use?" }));
    expect(q.container.querySelector(".band")!.textContent).toBe("Waiting for your input.");
    expect(q.container.textContent).not.toContain("Which branch should I use?");
    cleanup();
    const s = renderCard(makeSession({ status: "stale", lastSeenAt: 2_000_000 - 38_000, dropAt: 2_000_000 + 37_000 }));
    expect(s.container.textContent).toContain("Last heartbeat 0:38 ago. Goes away in 37s.");
  });

  it("Remove is its own element laid over the right end of the band, so the countdown text cannot move it (#144)", () => {
    const draw = (s = makeSession()) => render(<SessionCard s={s} now={2_000_000} config={CFG} entering={false} leaving={false} onOpen={() => {}} onRemove={() => {}} />);
    const stale = draw(makeSession({ status: "stale", dropAt: 2_037_000 }));
    expect(stale.container.querySelectorAll(".z3 .c")).toHaveLength(4);
    expect(stale.container.querySelector(".card-slot > .remove-bar .remove")).not.toBeNull();
    expect(stale.container.querySelector(".band .remove")).toBeNull();
    cleanup();
    const live = draw(makeSession({ status: "running" }));
    expect(live.container.querySelector(".remove-bar")).toBeNull();
  });

  it("a countdown under a minute has no space before the s, so the monospace face cannot open a wide gap", () => {
    const { container } = renderCard(makeSession({ status: "stale", lastSeenAt: 2_000_000 - 38_000, dropAt: 2_000_000 + 37_000 }));
    const monos = [...container.querySelectorAll(".band .mono")].map((e) => e.textContent);
    expect(monos).toEqual(["0:38", "37s"]);
    expect(container.querySelector(".band")!.textContent).toBe("Last heartbeat 0:38 ago. Goes away in 37s.");
  });

  it("the status band is the last thing in every card, whatever the card holds (#144)", () => {
    const cases = [
      makeSession({ status: "running" }),
      makeSession({ status: "running", plan: null, agents: [] }),
      makeSession({ status: "waiting", waitReason: "input" }),
      makeSession({ status: "stale", dropAt: 2_037_000 }),
      makeSession({ status: "done" }),
      makeSession({ status: "running", blowouts: blow(0, 2, 2), attached: false, hideAt: 2_100_000, reporter: "hooks" }),
    ];
    for (const s of cases) {
      const { container } = renderCard(s);
      const card = container.querySelector(".card")!;
      expect(card.lastElementChild!.className).toContain("band");
      expect(card.querySelectorAll(".band")).toHaveLength(1);
      cleanup();
    }
  });

  it("every status reads in the band, and a calm one is not 'hot'", () => {
    const run = renderCard(makeSession({ status: "running" }));
    expect(run.container.querySelector(".band")!.textContent).toBe("Running");
    expect(run.container.querySelector(".band")!.className).not.toContain("hot");
    cleanup();
    const done = renderCard(makeSession({ status: "done" }));
    expect(done.container.querySelector(".band")!.textContent).toBe("Done");
    cleanup();
    const stale = renderCard(makeSession({ status: "stale", dropAt: 2_037_000 }));
    expect(stale.container.querySelector(".band")!.className).toBe("band stale hot");
  });

  it("the heartbeat-lost message is one flex child, so the band's gap cannot split the sentence (#87)", () => {
    const { container } = renderCard(makeSession({ status: "stale", lastSeenAt: 2_000_000 - 34_000, dropAt: 2_000_000 + 41_000 }));
    const band = container.querySelector(".band.stale")!;
    expect(band.textContent).toBe("Last heartbeat 0:34 ago. Goes away in 41s.");
    // .band is display: flex with a gap; the icon and the sentence are its only children, and the sentence is one element.
    expect(band.childNodes).toHaveLength(2);
    expect(band.querySelector(".bl")!.textContent).toBe("Last heartbeat 0:34 ago. Goes away in 41s.");
  });

  it("a heartbeat-lost card counts down to the server's drop time, which can be later than the last heartbeat plus 75 s (#41)", () => {
    // The last heartbeat was 3:49 ago, but the server restarted since: the drop clock started then.
    const { container } = renderCard(makeSession({ status: "stale", lastSeenAt: 2_000_000 - 229_000, dropAt: 2_000_000 + 72_000 }));
    expect(container.textContent).toContain("Last heartbeat 3:49 ago. Goes away in 1:12.");
  });

  it("falls back to the lifecycle windows when the server sent no drop time", () => {
    const { container } = renderCard(makeSession({ status: "stale", lastSeenAt: 2_000_000 - 38_000, dropAt: null }));
    expect(container.textContent).toContain("Goes away in 37s.");
  });

  it("Remove is on a heartbeat-lost card only, and does not open the card (#41)", () => {
    const removed: string[] = [];
    const opened: string[] = [];
    const draw = (s = makeSession()) =>
      render(<SessionCard s={s} now={2_000_000} config={CFG} entering={false} leaving={false} onOpen={() => opened.push(s.id)} onRemove={() => removed.push(s.id)} />);
    draw(makeSession({ status: "running" }));
    expect(screen.queryByRole("button", { name: /^Remove / })).not.toBeInTheDocument();
    cleanup();
    const { container } = draw(makeSession({ id: "lost", name: "billing", status: "stale", dropAt: 2_037_000 }));
    expect(container.textContent).toContain("Goes away in 37s.");
    fireEvent.click(screen.getByRole("button", { name: "Remove billing from the fleet" }));
    expect(removed).toEqual(["lost"]);
    expect(opened).toEqual([]);
  });

  it("the readouts keep the cost, tokens, time and context each in one unbreakable value (#18, #144)", () => {
    const { container } = renderCard(makeSession({ costUsd: 8.55, context: { tokens: 283_200, window: 1_000_000, percent: 28 }, agents: [], startedAt: 2_000_000 - (15 * 3600 + 54 * 60) * 1000 }));
    const labels = [...container.querySelectorAll(".z3 .k")].map((e) => e.textContent);
    expect(labels).toEqual(["Cost", "Tokens", "Time", "Context"]);
    const values = [...container.querySelectorAll(".z3 .v")].map((e) => e.textContent);
    expect(values[0]).toBe("$8.55");
    expect(values[1]).toBe("283k");
    expect(values[2]).toMatch(/^15h\s?54m$/);
    expect(values[3]).toBe("28%");
  });

  it("shows the no-plan text and plan progress", () => {
    const { container } = renderCard(makeSession({ plan: null }));
    expect(container.textContent).toContain("No plan reported. Agents were launched ad hoc.");
    cleanup();
    const p = renderCard();
    expect(p.container.textContent).toContain("Migrate invoices to v2 schema · Port invoice endpoints");
    expect(p.container.textContent).toContain("1/4");
  });
});

describe("a waiting session", () => {
  function pageFor(over: Parameters<typeof makeSession>[0]) {
    atWall();
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession({ status: "waiting", ...over })] })} />);
    const cardText = container.querySelector(".wall .card")!.textContent;
    fireEvent.click(container.querySelector(".wall .card")!);
    return { container, cardText, callout: container.querySelector(".osum .band")! };
  }

  it("keeps the card short; the page leads with a plain message and the tool name (#50, #64)", () => {
    const plan = "ExitPlanMode(# Plan: Issue #24, effort as a colored indicator with a tooltip ## Context Reported by the maintainer on 2026-10-12 draws f";
    const { cardText, callout } = pageFor({ waitReason: "permission", waitNote: plan });
    expect(cardText).not.toContain("ExitPlanMode");
    expect(callout.querySelector(".bl")!.textContent).toBe("Waiting for your approval.");
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Tool: ExitPlanMode");
    expect(callout.textContent).not.toContain("# Plan");
  });

  it("reads a question tool as input, the same as the card and the feed (#68)", () => {
    const { callout } = pageFor({ waitReason: "permission", waitNote: 'AskUserQuestion([{"question":"What card width?"}])' });
    expect(callout.querySelector(".bl")!.textContent).toBe("Waiting for your input.");
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Tool: AskUserQuestion");
  });

  it("names the tool of a Bash permission prompt without its command", () => {
    const { callout } = pageFor({ waitReason: "permission", waitNote: "Bash(npm run e2e -- --grep long-running-suite)" });
    expect(callout.querySelector(".bl")!.textContent).toBe("Waiting for your approval.");
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Tool: Bash");
  });

  it("shows a short question as the detail under a plain input message", () => {
    const { callout } = pageFor({ waitReason: "input", waitNote: "Which branch should I use?" });
    expect(callout.querySelector(".bl")!.textContent).toBe("Waiting for your input.");
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Which branch should I use?");
  });

  it("leaves out a note clipped at the 160-character limit instead of presenting it as whole", () => {
    const { callout } = pageFor({ waitReason: "input", waitNote: "x".repeat(160) });
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal.");
  });

  it("names the tool when a settings hook reports only the bare tool name", () => {
    const { callout } = pageFor({ reporter: "hooks", waitReason: "permission", waitNote: "Bash" });
    expect(callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Tool: Bash");
  });

  it("works with no note, and with a notification message from settings hooks", () => {
    const none = pageFor({ waitReason: "permission", waitNote: null });
    expect(none.callout.querySelector(".bl")!.textContent).toBe("Waiting for your approval.");
    expect(none.callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal.");
    cleanup();
    const hooks = pageFor({ reporter: "hooks", waitReason: "permission", waitNote: "Claude needs your permission to use Bash" });
    expect(hooks.callout.querySelector(".bd")!.textContent).toBe("Answer in its terminal. Claude needs your permission to use Bash");
  });
});

describe("sessions reported by settings hooks", () => {
  it("are marked on the card and the orchestrator page says what is unavailable", () => {
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession({ reporter: "hooks", costUsd: null, plan: null, context: { tokens: null, window: null, percent: null } })] })} />);
    expect(container.querySelector(".wall .card")!.textContent).toContain("settings hooks");
    fireEvent.click(container.querySelector(".wall .card")!);
    const reporter = [...container.querySelectorAll(".facts > .fact")].find((f) => f.querySelector(".k")!.textContent === "Reporter")!;
    expect(reporter.getAttribute("title")).toContain("context, cost, tokens, the plan and which agent launched which are unavailable, so every agent shows under the orchestrator");
    expect(container.querySelector(".callout")).toBeNull();
  });
});

describe("reporter and server versions that do not match (#49)", () => {
  const chipOf = (container: HTMLElement) => container.querySelector(".wall .card .chip.warn");

  it("shows nothing extra when the versions match, or for a hooks session", () => {
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession(), makeSession({ id: "h", name: "hooked", reporter: "hooks", reporterVersion: null, compat: "unknown" })] })} />);
    expect(chipOf(container)).toBeNull();
    expect(container.querySelector(".top")!.textContent).not.toContain("update");
    expect(container.querySelector(".top")!.textContent).not.toContain("newer than the server");
  });

  it("marks an outdated reporter on the card and the top bar, and says what to do on its page", () => {
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession({ reporterVersion: "0.1.0", compat: "outdated" }), makeSession({ id: "s2", name: "other", reporterVersion: "0.1.5", compat: "outdated" })] })} />);
    expect(chipOf(container)!.textContent).toContain("0.1.0");
    expect(chipOf(container)!.textContent).toContain("update");
    expect(container.querySelector(".top")!.textContent).toContain("2 reporters need an update");
    fireEvent.click(container.querySelector(".wall .card")!);
    const cell = (c: HTMLElement) => [...c.querySelectorAll(".facts > .fact")].find((f) => f.querySelector(".k")!.textContent === "Reporter")!;
    expect(cell(container).getAttribute("title")).toMatch(/update the claude code reporter/i);
  });

  it("gives the opposite advice for a reporter newer than the server", () => {
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession({ reporterVersion: "0.9.0", compat: "newer" })] })} />);
    expect(chipOf(container)!.textContent).toContain("upgrade server");
    expect(container.querySelector(".top")!.textContent).toContain("1 reporter newer than the server");
    fireEvent.click(container.querySelector(".wall .card")!);
    const cell = [...container.querySelectorAll(".facts > .fact")].find((f) => f.querySelector(".k")!.textContent === "Reporter")!;
    expect(cell.getAttribute("title")).toMatch(/upgrade the Podium server/i);
  });
});

describe("Remove a heartbeat-lost session (#41)", () => {
  it("the card and the rail row each post to the drop route, with no token", () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const st = stateFrom({ sessions: [makeSession({ id: "run", name: "alive" }), makeSession({ id: "lost", name: "billing", status: "stale", dropAt: Date.now() + 40_000 })] });
      const { container } = render(<FleetView state={st} />);
      const railX = container.querySelectorAll(".rail .rx");
      expect(railX).toHaveLength(1);
      fireEvent.click(railX[0]!);
      fireEvent.click(container.querySelector(".wall .card-slot .remove")!);
      // The top bar also asks /api/tls/status for the certificate pill (#586), and the page who is signed in (#1389); only the drops count here.
      const drops = fetchMock.mock.calls.filter((c) => c[0] !== "/api/tls/status" && c[0] !== "/api/admin/notice" && c[0] !== "/api/fleet/respond/me");
      expect(drops).toHaveLength(2);
      for (const call of drops) {
        expect(call[0]).toBe("/api/fleet/sessions/lost/drop");
        expect(call[1]).toEqual({ method: "POST" });
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("the orchestrator page offers Remove now for a heartbeat-lost session", () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const st = stateFrom({ sessions: [makeSession({ id: "lost", name: "billing", status: "stale", dropAt: Date.now() + 40_000 })] });
      const { container } = render(<FleetView state={st} />);
      fireEvent.click(container.querySelector(".wall .card")!);
      expect(container.textContent).toContain("Goes away in");
      fireEvent.click(screen.getByRole("button", { name: "Remove now" }));
      expect(fetchMock).toHaveBeenCalledWith("/api/fleet/sessions/lost/drop", { method: "POST" });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("subagents running tile (#169, #196)", () => {
  it("labels the second tile Subagents running and shows only the number running", () => {
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession()], kpis: makeKpis({ agentsRunning: 3, agentsTotal: 7 }) })} />);
    const tile = [...container.querySelectorAll(".kpis .kpi")].find((t) => t.querySelector(".k")?.textContent === "Subagents running")!;
    expect(tile).toBeTruthy();
    expect(tile.querySelector(".v span")!.textContent).toBe("3");
    expect(tile.textContent).not.toContain("this run");
    expect(tile.textContent).not.toContain("forks included");
    expect(tile.querySelector(".kpi-cap")).toBeNull();
    expect(tile.querySelector(".v small")).toBeNull();
    expect(container.querySelector(".kpis")!.textContent).not.toContain("Agents running");
  });
});

describe("fleet cost with an unpriced session (#66)", () => {
  it("says how many sessions the cost total leaves out", () => {
    const st = stateFrom({ sessions: [makeSession()], kpis: makeKpis({ unpricedSessions: 2 }) });
    render(<FleetView state={st} />);
    expect(screen.getByText("not counting 2 unpriced sessions")).toBeInTheDocument();
  });

  it("keeps the cost sparkline next to the note, because the priced spend is still there (#276)", () => {
    const st = stateFrom({ sessions: [makeSession()], kpis: makeKpis({ unpricedSessions: 1, costPerMinute: [0, 1, 2, 1] }) });
    const { container } = render(<FleetView state={st} />);
    const tile = [...container.querySelectorAll(".kpi")].find((t) => t.textContent?.includes("Est. cost today"))!;
    expect(tile.textContent).toContain("not counting 1 unpriced session");
    expect(tile.querySelector("svg.sp")).not.toBeNull();
  });

  it("adds no note when every session is priced", () => {
    render(<FleetView state={stateFrom({ sessions: [makeSession()] })} />);
    expect(screen.queryByText(/unpriced/)).toBeNull();
  });
});


describe("sessions nobody is attached to (#45)", () => {
  it("shows a dashed card with a chip and countdown, then sets it aside behind a fold line that can bring it back", () => {
    const now = Date.now();
    const st = stateFrom({
      sessions: [
        makeSession({ id: "a", name: "attached-one" }),
        makeSession({ id: "soon", name: "soon-gone", attached: false, hideAt: now + 30_000 }),
        makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: now - 1_000, costUsd: 2.5 }),
      ],
    });
    const { container } = render(<FleetView state={st} />);
    const names = [...container.querySelectorAll(".wall .card .nm")].map((e) => e.textContent);
    expect(names).toContain("attached-one");
    expect(names).toContain("soon-gone");
    expect(names).not.toContain("long-gone");
    const soon = [...container.querySelectorAll(".wall .card")].find((c) => c.textContent?.includes("soon-gone"))!;
    expect(soon.className).toContain("detached");
    expect(soon.textContent).toContain("nobody attached");
    expect(soon.textContent).toMatch(/hides in/);
    expect(screen.getByText("1 background session hidden")).toBeInTheDocument();
    // The setting lives on the server: the link asks for it and the state it comes back in shows them.
    const fetchFn = vi.fn(() => Promise.resolve(new Response("{}", { status: 200 })));
    vi.stubGlobal("fetch", fetchFn);
    fireEvent.click(screen.getByRole("button", { name: "Show them" }));
    expect(fetchFn).toHaveBeenCalledWith("/api/fleet/wall/background-sessions", expect.objectContaining({ method: "PUT", body: JSON.stringify({ show: true }) }));
    vi.unstubAllGlobals();
  });

  it("shows them when the server setting is on, with a Hide them link", () => {
    const now = Date.now();
    const st = stateFrom({
      sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: now - 1_000 })],
      wall: { notices: { "background-sessions": true }, showBackgroundSessions: true, cardTitleMachine: false },
    });
    const { container } = render(<FleetView state={st} />);
    expect([...container.querySelectorAll(".wall .card .nm")].map((e) => e.textContent)).toContain("long-gone");
    expect(screen.getByRole("button", { name: "Hide them" })).toBeInTheDocument();
  });
});

describe("wall notices (#114)", () => {
  const hidden = () => stateFrom({ sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })] });

  it("is in the lower-right corner, an ordinary notice with its word, and not in the wall (#1506)", () => {
    const { container } = render(<FleetView state={hidden()} />);
    const stack = container.querySelector(".corner")!;
    expect(stack).toBeTruthy();
    expect(stack).toHaveAttribute("aria-label", "Notices");
    expect(container.querySelector(".wall-area")!.contains(stack)).toBe(false);
    const note = within(stack as HTMLElement).getByRole("status", { name: "Info: Background sessions" });
    expect(note).toHaveClass("cnote", "info");
    expect(note).toHaveTextContent("Info");
    expect(note).toHaveTextContent("1 background session hidden");
    expect(container.querySelectorAll(".cnote")).toHaveLength(1);
    expect(container.querySelector(".notices")).toBeNull();
  });


  it("returns after its X when the number of hidden background sessions changes, and stays gone while it does not (#1657)", () => {
    const gone = (id: string) => makeSession({ id, name: id, attached: false, hideAt: Date.now() - 1_000 });
    const { rerender } = render(<FleetView state={stateFrom({ sessions: [gone("one")] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Close notice: Background sessions" }));
    expect(screen.queryByText("1 background session hidden")).toBeNull();
    rerender(<FleetView state={stateFrom({ sessions: [gone("one")] })} />);
    expect(screen.queryByText("1 background session hidden")).toBeNull();
    rerender(<FleetView state={stateFrom({ sessions: [gone("one"), gone("two")] })} />);
    expect(screen.getByText("2 background sessions hidden")).toBeInTheDocument();
  });

  it("turns off with its Turn off button, says which notice was turned off and links to Admin > Settings, and the confirmation has its own X", async () => {
    const fetchFn = vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 })));
    vi.stubGlobal("fetch", fetchFn);
    render(<FleetView state={hidden()} />);
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(fetchFn).toHaveBeenCalledWith("/api/fleet/notices/background-sessions/close", { method: "POST" });
    const toast = (await screen.findByText("Notice turned off")).closest(".cnote") as HTMLElement;
    expect(toast).toHaveTextContent("Background sessions");
    expect(within(toast).getByRole("link", { name: /Open Admin > Settings/ })).toHaveAttribute("href", "#/admin/settings");
    fireEvent.click(within(toast).getByRole("button", { name: "Close this message" }));
    expect(screen.queryByText("Notice turned off")).toBeNull();
    vi.unstubAllGlobals();
  });

  it("keeps the confirmation while the pointer or focus is on it, and clears it a full wait after both leave (WCAG 2.2.1)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))));
    render(<FleetView state={hidden()} />);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const toast = screen.getByText("Notice turned off").closest(".cnote") as HTMLElement;
      fireEvent.mouseEnter(toast);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      fireEvent.mouseLeave(toast);
      act(() => void vi.advanceTimersByTime(9_000));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      const link = within(toast).getByRole("link", { name: /Open Admin > Settings/ });
      fireEvent.focus(link);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      fireEvent.blur(link, { relatedTarget: within(toast).getByRole("button", { name: "Close this message" }) });
      act(() => void vi.advanceTimersByTime(30_000));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      fireEvent.blur(link, { relatedTarget: null });
      act(() => void vi.advanceTimersByTime(9_999));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      act(() => void vi.advanceTimersByTime(2));
      expect(screen.queryByText("Notice turned off")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("keeps the confirmation when the pointer leaves while focus is still inside it (WCAG 2.2.1)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))));
    render(<FleetView state={hidden()} />);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const toast = screen.getByText("Notice turned off").closest(".cnote") as HTMLElement;
      const link = within(toast).getByRole("link", { name: /Open Admin > Settings/ });
      fireEvent.focus(link);
      fireEvent.mouseEnter(toast);
      fireEvent.mouseLeave(toast);
      act(() => void vi.advanceTimersByTime(30_000));
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      fireEvent.blur(link, { relatedTarget: null });
      act(() => void vi.advanceTimersByTime(10_001));
      expect(screen.queryByText("Notice turned off")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("does not render a notice that is switched off in Admin", () => {
    const st = stateFrom({
      sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })],
      wall: { notices: { "background-sessions": false }, showBackgroundSessions: false, cardTitleMachine: false },
    });
    const { container } = render(<FleetView state={st} />);
    expect(container.querySelector(".cnote")).toBeNull();
    expect(container.querySelector(".corner")).toBeNull();
  });
});

describe("the update notice (#499)", () => {
  const RELEASE = "https://github.com/eengelking/podium/releases/tag/v0.15.0";
  const server = { version: "0.14.3", build: null, reporterSupport: { min: "0.2.0", max: "0.4.0" } };
  const wall = (update: { latest: string; url: string } | null | undefined) => ({
    notices: { "background-sessions": true },
    showBackgroundSessions: false,
    cardTitleMachine: false,
    ...(update === undefined ? {} : { update }),
  });
  const newer = () => stateFrom({ server, wall: wall({ latest: "0.15.0", url: RELEASE }) });

  it("says which release is available, with the release notes link, and which version runs only on hover (#1394)", () => {
    const { container } = render(<FleetView state={newer()} />);
    const note = container.querySelector(".cnote") as HTMLElement;
    const pill = within(note).getByText("Podium 0.15.0 is available").parentElement!;
    expect(pill).toHaveAttribute("title", "You are running 0.14.3");
    expect(note).not.toHaveTextContent("You are running");
    const link = within(note).getByRole("link", { name: "Release notes" });
    expect(link).toHaveAttribute("href", RELEASE);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("names a development build and a nightly in the hover, with the label", () => {
    for (const [extra, label] of [[{ build: "a1b2c3d4" }, "0.14.3-dev+a1b2c3d4"], [{ build: "a1b2c3d4", nightly: "20261201" }, "0.14.3-nightly.20261201+a1b2c3d4"]] as const) {
      const { container, unmount } = render(<FleetView state={stateFrom({ server: { ...server, ...extra }, wall: wall({ latest: "0.15.0", url: RELEASE }) })} />);
      expect(within(container.querySelector(".cnote") as HTMLElement).getByText("Podium 0.15.0 is available").parentElement).toHaveAttribute("title", `You are running ${label}`);
      unmount();
    }
  });

  it("shows nothing when there is no newer release, or the server sends no update field", () => {
    for (const w of [wall(null), wall(undefined)]) {
      const { container, unmount } = render(<FleetView state={stateFrom({ server, wall: w })} />);
      expect(container.querySelector(".corner")).toBeNull();
      unmount();
    }
  });

  it("joins the other notices in the corner (#1506)", () => {
    const st = stateFrom({ server, sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })], wall: wall({ latest: "0.15.0", url: RELEASE }) });
    const { container } = render(<FleetView state={st} />);
    expect(container.querySelectorAll(".corner .cnote")).toHaveLength(1);
    expect(container.querySelector(".corner .cpos")).toHaveTextContent("1 of 2");
    expect(screen.getByTestId("notice-bell")).toHaveTextContent("2 notices");
  });

  it("skips the release it names with its button, and the confirmation says it comes back for a newer one and links to Admin > Settings", async () => {
    const fetchFn = vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 })));
    vi.stubGlobal("fetch", fetchFn);
    try {
      render(<FleetView state={newer()} />);
      fireEvent.click(screen.getByRole("button", { name: "Skip 0.15.0" }));
      expect(fetchFn).toHaveBeenCalledWith("/api/fleet/update-notice/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: "0.15.0" }),
      });
      const toast = (await screen.findByText("Notice dismissed")).closest(".cnote") as HTMLElement;
      expect(toast).toHaveTextContent("“Update available” will show again when a release newer than 0.15.0 comes out.");
      expect(toast).toHaveTextContent("turn the release check off in Admin > Settings");
      expect(within(toast).getByRole("link", { name: /Open Admin > Settings/ })).toHaveAttribute("href", "#/admin/settings");
      fireEvent.click(within(toast).getByRole("button", { name: "Close this message" }));
      expect(screen.queryByText("Notice dismissed")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives the Update available and Background sessions notices an X that dismisses for this person only: nothing is sent, and it stays gone in this browser", () => {
    const fetchFn = vi.fn();
    vi.stubGlobal("fetch", fetchFn);
    try {
      const st = stateFrom({ server, sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })], wall: wall({ latest: "0.15.0", url: RELEASE }) });
      const first = render(<FleetView state={st} />);
      fireEvent.click(screen.getByTestId("notice-bell"));
      fireEvent.click(screen.getByRole("button", { name: "Close notice: Update available" }));
      fireEvent.click(screen.getByRole("button", { name: "Close notice: Background sessions" }));
      expect(fetchFn.mock.calls.filter(([url]) => /notices?\/|update-notice/.test(String(url)) && /close/.test(String(url)))).toEqual([]);
      expect(screen.queryByText("Notice dismissed")).toBeNull();
      expect(screen.queryByText("Notice turned off")).toBeNull();
      expect(document.querySelector(".cnote")).toBeNull();
      first.unmount();
      // A reload in the same browser keeps them gone; a release newer than the one dismissed shows again.
      const again = render(<FleetView state={st} />);
      expect(again.container.querySelector(".corner")).toBeNull();
      again.unmount();
      render(<FleetView state={stateFrom({ server, wall: wall({ latest: "0.16.0", url: RELEASE }) })} />);
      expect(screen.getByText("Podium 0.16.0 is available")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("has Release notes, Skip and Hide them / Turn off in the card's own buttons", () => {
    render(<FleetView state={stateFrom({ server, sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })], wall: wall({ latest: "0.15.0", url: RELEASE }) })} />);
    fireEvent.click(screen.getByTestId("notice-bell"));
    const names = [...document.querySelectorAll(".nlist .cnote .acts .btn")].map((b) => b.textContent);
    expect(names).toEqual(["Show them", "Turn off", "Release notes", "Skip 0.15.0"]);
  });

  it("says so when the skip did not reach the server, and keeps the notice", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("{}", { status: 500 }))));
    try {
      const { container } = render(<FleetView state={newer()} />);
      fireEvent.click(screen.getByRole("button", { name: "Skip 0.15.0" }));
      expect(await screen.findByText(/Could not close the notice: HTTP 500\. Try again\./)).toBeInTheDocument();
      expect(screen.queryByText("Notice dismissed")).toBeNull();
      expect(container.querySelector(".cnote")).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the notice across a wall event and drops it when the server stops sending it", () => {
    const st = newer();
    const kept = fleetReducer(st, { type: "wall", wall: { ...st.wall, showBackgroundSessions: true } });
    expect(kept.wall.update).toEqual({ latest: "0.15.0", url: RELEASE });
    const gone = fleetReducer(st, { type: "wall", wall: { ...st.wall, update: null } });
    const { container } = render(<FleetView state={gone} />);
    expect(container.querySelector(".corner")).toBeNull();
  });

  it("gives a second closed notice its own confirmation and its own wait (#1506)", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))));
    render(<FleetView state={stateFrom({ server, sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })], wall: wall({ latest: "0.15.0", url: RELEASE }) })} />);
    vi.useFakeTimers();
    try {
      const flushClose = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
      // The list has every notice on screen at once.
      fireEvent.click(screen.getByTestId("notice-bell"));
      fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
      await flushClose();
      expect(screen.queryByText("Notice turned off")).not.toBeNull();
      act(() => void vi.advanceTimersByTime(8_000));
      fireEvent.click(screen.getByRole("button", { name: "Skip 0.15.0" }));
      await flushClose();
      expect(screen.queryByText("Notice dismissed")).not.toBeNull();
      // The first confirmation's wait would end here; the second one's has only begun.
      const card = () => screen.getByText("Notice dismissed").closest(".cnote")!;
      act(() => void vi.advanceTimersByTime(3_000));
      expect(card().querySelector(".ncd")).not.toBeNull();
      // It has a link, so it folds: it stays listed, with no countdown.
      act(() => void vi.advanceTimersByTime(7_100));
      expect(card().querySelector(".ncd")).toBeNull();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it("closing the background-sessions note still says it was turned off, not dismissed", async () => {
    vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response('{"ok":true}', { status: 200 }))));
    try {
      render(<FleetView state={stateFrom({ server, sessions: [makeSession({ id: "gone", name: "long-gone", attached: false, hideAt: Date.now() - 1_000 })], wall: wall({ latest: "0.15.0", url: RELEASE }) })} />);
      fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
      expect(await screen.findByText("Notice turned off")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("more on sessions nobody is attached to (#45)", () => {
  it("looks the same as before for a session whose reporter does not say", () => {
    const st = stateFrom({ sessions: [makeSession({ attached: null, hideAt: null })] });
    const { container } = render(<FleetView state={st} />);
    expect(container.querySelector(".wall .card.detached")).toBeNull();
    expect(container.querySelector(".fold")).toBeNull();
  });
});

describe("wall columns (#145)", () => {
  const wallArea = (container: HTMLElement) => container.querySelector(".wall-area") as HTMLElement;
  const measured = (width: number) =>
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("wall-area") ? width : 0;
    });
  afterEach(() => vi.restoreAllMocks());

  it("fits as many 360 px columns as the wall's own width allows, never more than the cards", () => {
    measured(1215);
    const four = stateFrom({ sessions: [1, 2, 3, 4].map((n) => makeSession({ id: `s${n}`, name: `n${n}` })) });
    const { container, unmount } = render(<FleetView state={four} />);
    expect(wallArea(container).style.getPropertyValue("--wall-cols")).toBe("3");
    unmount();
    const two = stateFrom({ sessions: [1, 2].map((n) => makeSession({ id: `s${n}`, name: `n${n}` })) });
    const second = render(<FleetView state={two} />);
    expect(wallArea(second.container).style.getPropertyValue("--wall-cols")).toBe("2");
  });

  it("gives a lone card half the wall", () => {
    measured(1600);
    const { container } = render(<FleetView state={stateFrom({ sessions: [makeSession()] })} />);
    expect(wallArea(container).style.getPropertyValue("--wall-cols")).toBe("2");
  });
});

describe("card layout CSS (#144)", () => {
  const css = readFileSync(resolve(process.cwd(), "src/fleet/fleet.css"), "utf8");
  const rule = (sel: string) => css.split("\n").find((l) => l.startsWith(`${sel} {`)) ?? "";

  it("spare height opens between the first two layers, so readouts and band stay together at the bottom", () => {
    expect(rule(".podium .card.sc .z2")).toContain("margin-top: auto");
    expect(rule(".podium .band")).not.toContain("margin-top");
    expect(rule(".podium .card.sc .z3")).not.toContain("margin-top");
  });

  it("the band has a fixed minimum height, so Remove can be laid over its right end from the bottom edge", () => {
    expect(rule(".podium .band")).toContain("min-height: 52px");
    const bar = rule(".podium .card-slot.has-remove > .remove-bar");
    expect(bar).toContain("position: absolute");
    expect(bar).toContain("bottom: 1px");
  });
});

describe("card titles with the machine (#480)", () => {
  const titles = (container: HTMLElement) => [...container.querySelectorAll(".wall .card .nm")].map((e) => e.textContent);
  const machine = (name: string) => ({ name, id: "m1", os: null });
  const wall = (on: boolean) => ({ notices: { "background-sessions": true }, showBackgroundSessions: false, cardTitleMachine: on });

  it("titles a card with the session name alone while the setting is off", () => {
    const st = stateFrom({ sessions: [makeSession({ id: "a", name: "Foobar", machine: machine("Silverbolt") })], wall: wall(false) });
    expect(titles(render(<FleetView state={st} />).container)).toEqual(["Foobar"]);
  });

  it("titles a card machine | session while it is on, and reads an older server's wall with no setting as off", () => {
    const sessions = [makeSession({ id: "a", name: "Foobar", machine: machine("Silverbolt") })];
    expect(titles(render(<FleetView state={stateFrom({ sessions, wall: wall(true) })} />).container)).toEqual(["Silverbolt | Foobar"]);
    cleanup();
    const old = { notices: { "background-sessions": true }, showBackgroundSessions: false } as ReturnType<typeof wall>;
    expect(titles(render(<FleetView state={stateFrom({ sessions, wall: old })} />).container)).toEqual(["Foobar"]);
  });

  it("falls back to the session name when the machine is unknown, and to the machine when the session has no name", () => {
    expect(cardTitle(makeSession({ name: "Foobar", machine: null }), true)).toBe("Foobar");
    expect(cardTitle(makeSession({ name: "Foobar", machine: machine("  ") }), true)).toBe("Foobar");
    expect(cardTitle(makeSession({ name: "", machine: machine("Silverbolt") }), true)).toBe("Silverbolt");
    expect(cardTitle(makeSession({ name: "Foobar", machine: machine("Silverbolt") }), false)).toBe("Foobar");
  });
});
