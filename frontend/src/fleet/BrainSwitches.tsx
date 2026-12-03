// The brain's switches on My reporters (#1395, SPEC 13.1 and 13.8, mockup/podium-my-reporters-brain.html): a Brain column in the table of the person's reporters, a Memories button on each row, and the window it opens.
// The window has the two tabs that have data today, Settings and Maintainer. The mode is `off` until the person turns it on, and the machine has the last word: a session does the lowest of the Admin's switch, the machine's
// own `brain` option and this mode. It is the person's own data; the Admin sees none of it. The window's other tabs (Status, Folders, Harness memory) and the read and write choice have no data yet and are not drawn.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { lowerBrainMode, type BrainMode } from "../../../plugin/core/protocol";
import { Panel, Section } from "./admin/Page";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { Tip } from "./components/Tip";
import { harnessesOnMachine, harnessesToShow, OPENCODE_RESTART, OPENCODE_SETTINGS_FILE, OPTION_CMD } from "./pluginOptions";
import type { BrainAccess, BrainReporter, BrainSwitchesApi } from "./respondApi";

const WORD: Record<BrainMode, string> = {
  off: "Off",
  sync: "Sync",
  memory: "Memory",
};

/** The part of a session this window reads: its harness and the machine it runs on, to say how a machine's option is set. */
export type SessionHarness = {
  harness?: string | null;
  machine?: { id: string } | null;
};

/** What the page holds for the brain: the read, the last failure to save, and the changes. */
export interface BrainState {
  data: BrainAccess | null;
  loadErr: string;
  err: string;
  said: string;
  setMode: (r: BrainReporter, mode: BrainMode) => Promise<void>;
  setAgent: (r: BrainReporter, project: { id: number; name: string }, allow: boolean) => Promise<void>;
}

const failWords = (e: unknown): string => (e instanceof Error && e.message ? e.message : "the server did not answer");

/** One read of the brain's switches, asked again every few seconds while the page is open and when the Admin turns the flag on or off, and the changes the page makes. */
export function useBrainAccess(api: BrainSwitchesApi | undefined, on: boolean, brainOn: boolean): BrainState {
  const [data, setData] = useState<BrainAccess | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [err, setErr] = useState("");
  const [said, setSaid] = useState("");

  const reload = useCallback(async () => {
    if (!api) return;
    try {
      setData(await api.access());
      setLoadErr("");
    } catch (e) {
      setLoadErr(failWords(e));
    }
  }, [api]);

  useEffect(() => {
    if (!on || !api) return;
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, 10_000);
    return () => clearInterval(t);
  }, [on, api, brainOn, reload]);

  const setMode = async (r: BrainReporter, mode: BrainMode) => {
    if (!api) return;
    setErr("");
    setSaid(`Brain on ${r.machine}: ${WORD[mode]}.`);
    setData(
      (d) =>
        d && {
          ...d,
          reporters: d.reporters.map((x) => (x.key === r.key ? { ...x, mode } : x)),
        },
    );
    try {
      await api.setMode(r.key, mode);
    } catch (e) {
      setErr(`Could not save the change: ${failWords(e)}. Nothing changed.`);
    }
    await reload();
  };

  const setAgent = async (r: BrainReporter, project: { id: number; name: string }, allow: boolean) => {
    if (!api) return;
    setErr("");
    setSaid(`Agents on ${r.machine} may act as maintainer in ${project.name}: ${allow ? "On" : "Off"}.`);
    setData(
      (d) =>
        d && {
          ...d,
          agents: allow ? [...d.agents, { reporterKey: r.key, projectId: project.id }] : d.agents.filter((a) => !(a.reporterKey === r.key && a.projectId === project.id)),
        },
    );
    try {
      await api.setAgent(r.key, project.id, allow);
    } catch (e) {
      setErr(`Could not save the change: ${failWords(e)}. Nothing changed.`);
    }
    await reload();
  };

  return { data, loadErr, err, said, setMode, setAgent };
}

/** Why the mode chosen is not what sessions do, or null when it is. */
export function whyNot(adminOn: boolean, r: BrainReporter): string | null {
  if (r.mode === "off") return null;
  if (!adminOn) return "Your Admin has turned the brain off.";
  if (r.option === null) return "This machine has not said what it allows yet. Its reporter may be older than the brain.";
  if (r.option === "off") return "This machine has not allowed the brain. Only the machine can: set its brain option.";
  if (lowerBrainMode(r.option, r.mode) !== r.mode) return `This machine allows only ${WORD[r.option]}.`;
  return null;
}

/** The Brain cell of a row (mockup, "brainCell"): one word, the mode its sessions really run, with a note on it when something needs saying. */
export function BrainCell({ r, adminOn }: { r: BrainReporter | undefined; adminOn: boolean }) {
  if (!r) return <span className="muted">…</span>;
  const effective = adminOn ? r.effective : "off";
  const notes: string[] = [];
  if (!adminOn) notes.push("Turned off by your Admin. Agents on this machine have no memory tools.");
  else if (r.option === null) notes.push("Not said. This machine has not said what it allows yet, and its reporter may be older than the brain.");
  else if (r.option === "off") notes.push("Not allowed on this machine. Only the machine can allow it.");
  else if (r.mode === "memory" && r.option === "sync") notes.push("Memory is not allowed there. It runs in Sync until it is.");
  const kind = effective === "off" ? (notes.length ? "serious" : "off") : "ok";
  const badge = (
    <span className={`badge ${kind}`}>
      {kind === "serious" ? <IconWarn /> : <span className={effective === "off" ? "dot" : "dot running"} aria-hidden="true" />}
      {WORD[effective]}
    </span>
  );
  return (
    <span data-testid="brain-cell" data-machine={r.machine}>
      {notes.length ? (
        <Tip className="tt" text={notes.join(" ")}>
          {badge}
        </Tip>
      ) : (
        badge
      )}
    </span>
  );
}

/** The Memories button of a row. */
export function MemoriesButton({ machine, onOpen }: { machine: string; onOpen: (el: HTMLButtonElement) => void }) {
  return (
    <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Memories on ${machine}`} data-testid="brain-open" onClick={(e) => onOpen(e.currentTarget)}>
      Memories
    </button>
  );
}

/** Said once, while no machine uses the brain (mockup, "offIntro"). */
export function BrainIntro({ data }: { data: BrainAccess | null }) {
  if (!data || !data.on || data.reporters.length === 0) return null;
  if (!data.reporters.every((r) => r.mode === "off") || !data.reporters.some((r) => r.option !== "off")) return null;
  return (
    <Panel>
      <div className="pm-note" data-testid="brain-intro">
        <h2>The brain is off on all your machines</h2>
        <p className="hint">Turn it on for one machine with its Memories button. Its agents can then use the brain, in the mode you choose. The machine's own brain option must allow it too.</p>
      </div>
    </Panel>
  );
}

/** The table of the person's reporters when orchestrator messaging is off, so there is no Messaging table to hold the Brain column (mockup, "reportersTable"). */
export function BrainReporters({ state, adminOn, onOpen }: { state: BrainState; adminOn: boolean; onOpen: (key: string, el: HTMLButtonElement) => void }) {
  const { data, loadErr } = state;
  return (
    <Section id="pm-brain-h" title="Your reporters" help="Every machine that reports with your name and token. Memories sets what each may do with the brain.">
      <Panel>
        {!data && loadErr && (
          <div className="errbox" role="alert">
            Could not load the brain's switches: {loadErr}. It tries again by itself every few seconds.
          </div>
        )}
        {!data && !loadErr && <div className="hint">Loading…</div>}
        {data && data.reporters.length === 0 && <p className="hint">A machine shows here once it reports with your name.</p>}
        {data && data.reporters.length > 0 && (
          <>
            <div className="tw2">
              <table className="bt" aria-label="The brain on your reporters" data-testid="brain-table">
                <thead>
                  <tr>
                    <th scope="col">Machine</th>
                    <th scope="col">System</th>
                    <th scope="col">Brain</th>
                    <th scope="col">
                      <span className="vh">Memories</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.reporters.map((r) => (
                    <tr key={r.key}>
                      <td className="name">
                        <span className="pm-name strong" title={r.key}>
                          {r.machine}
                        </span>
                      </td>
                      <td className="mm-c" data-l="System">
                        {r.os ?? "Unknown"}
                      </td>
                      <td className="mm-c" data-l="Brain">
                        <BrainCell r={r} adminOn={adminOn} />
                      </td>
                      <td className="mm-c">
                        <MemoriesButton machine={r.machine} onOpen={(el) => onOpen(r.key, el)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="apager">
              <span className="hint" role="status">
                Showing 1 to {data.reporters.length} of {data.reporters.length}
              </span>
            </div>
          </>
        )}
      </Panel>
    </Section>
  );
}

/** A group of buttons where one is pressed (mockup, "seg"). */
function Seg<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { id: T; label: string; off?: boolean }[];
  value: T | "";
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <span className="seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} disabled={disabled || o.off} onClick={() => value !== o.id && onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

const SwitchRow = ({ name, text, children }: { name: string; text: string; children: ReactNode }) => (
  <div className="srow">
    <div className="setname">
      <b>{name}</b>
      <p className="hint">{text}</p>
    </div>
    <div>{children}</div>
  </div>
);

/** How the machine's own option is set, for the harnesses it runs (mockup, "optionHow"). */
function optionHow(want: string, harnesses: readonly string[]): string {
  return harnesses
    .map((h) =>
      h === "claude-code"
        ? `In Claude Code there, run ${OPTION_CMD} and set brain to ${want}.`
        : `In OpenCode there, add PODIUM_BRAIN=${want} to ${OPENCODE_SETTINGS_FILE}, then run ${OPENCODE_RESTART}.`,
    )
    .join(" ");
}

const Warn = ({ children }: { children: ReactNode }) => (
  <div className="warnbar" role="status">
    <IconWarn className="wicon" />
    <div className="tx">{children}</div>
  </div>
);

/** What a session there has to know first: why it cannot use the brain, or why it uses less than was chosen (mockup, "alerts"). */
function Alerts({ r, adminOn, how }: { r: BrainReporter; adminOn: boolean; how: (want: string) => string }) {
  if (!adminOn)
    return (
      <Warn>
        <b>Your Admin has turned the brain off.</b> Nothing is deleted, and your choices are kept.
      </Warn>
    );
  if (r.option === "off")
    return (
      <Warn>
        <b>This machine has not allowed the brain.</b> Only the machine can allow it: a browser cannot. {how("sync or memory")}
      </Warn>
    );
  if (r.option === null)
    return (
      <Warn>
        <b>This machine has not said what it allows yet.</b> Its reporter may be older than the brain, which needs 1.8 or later. If it is current, it says so with its next report.
      </Warn>
    );
  if (r.option === "sync" && r.mode === "memory")
    return (
      <Warn>
        <b>Sessions there do Sync.</b> You chose Memory, and this machine allows only Sync. {how("memory")}
      </Warn>
    );
  return null;
}

function SettingsTab({ r, adminOn, state }: { r: BrainReporter; adminOn: boolean; state: BrainState }) {
  const locked = !adminOn || r.option === "off";
  const on = r.mode !== "off";
  const brainText = on ? "Agents there may use the brain, in the mode below." : "Agents there have no memory tools. The harness keeps its own memory.";
  const modeText = !on
    ? "Sync or Memory, once Brain is on."
    : r.mode === "memory"
      ? "The brain takes the place of the harness's own memory."
      : "Agents ask for memories with a tool. The harness keeps its own memory.";
  const modeWhy = locked ? "" : !on ? "Turn Brain on first." : r.option === "sync" ? "Memory is not allowed there." : "";
  return (
    <>
      <div className="pm-defs">
        <SwitchRow name="Brain" text={brainText}>
          <Seg
            label={`Brain on ${r.machine}`}
            options={
              [
                { id: "off", label: "Off" },
                { id: "on", label: "On" },
              ] as const
            }
            value={on ? "on" : "off"}
            disabled={locked}
            onChange={(v) => void state.setMode(r, v === "on" ? "sync" : "off")}
          />
        </SwitchRow>
        <SwitchRow name="Mode" text={modeText}>
          <Seg
            label={`Mode on ${r.machine}`}
            options={
              [
                { id: "sync", label: "Sync" },
                { id: "memory", label: "Memory", off: r.option === "sync" },
              ] as const
            }
            value={on ? (r.mode as "sync" | "memory") : ""}
            disabled={locked || !on}
            onChange={(v) => void state.setMode(r, v)}
          />
          {modeWhy && <span className="hint">{modeWhy}</span>}
        </SwitchRow>
      </div>
      <p className="hint">A session does the lower of these switches and the machine's own brain option.</p>
    </>
  );
}

function MaintainerTab({ r, adminOn, state }: { r: BrainReporter; adminOn: boolean; state: BrainState }) {
  const data = state.data;
  if (!data) return null;
  if (data.projects.length === 0) return <p className="hint">You are not a maintainer of any project, so there is nothing to allow.</p>;
  const ro = !adminOn || r.effective === "off";
  return (
    <>
      <h3>Agent may act as maintainer</h3>
      <p className="hint">
        Off by default. Where on, agents on this machine act as you would in that project, and never decide a request from one of your own sessions. Each act is logged with the agent and you.
      </p>
      {ro && <p className="hint">{!adminOn ? "Your Admin has turned the brain off." : "Needs the brain on for this machine."} What you chose here is kept.</p>}
      <div className="pm-defs">
        {data.projects.map((p) => {
          const allowed = data.agents.some((a) => a.reporterKey === r.key && a.projectId === p.id);
          const id = `pm-agent-${p.id}`;
          return (
            <div className="srow" key={p.id}>
              <div className="setname">
                <b id={`${id}-n`}>{p.name}</b>
              </div>
              <div className="sw">
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowed}
                  aria-label={`Agent may act as maintainer of ${p.name} on ${r.machine}`}
                  disabled={ro}
                  onClick={() => void state.setAgent(r, p, !allowed)}
                />
                <span>{allowed ? "On" : "Off"}</span>
              </div>
            </div>
          );
        })}
      </div>
      {data.others.length > 0 && <p className="hint">You are not a maintainer of {data.others.join(", ")}, so there is nothing to allow there.</p>}
    </>
  );
}

/** The window one reporter's Memories button opens (mockup, "memModal"): its settings, and for a maintainer the permission for its agents. */
export function MemoriesDialog({
  reporterKey,
  state,
  adminOn,
  sessions,
  opener,
  onClose,
}: {
  reporterKey: string;
  state: BrainState;
  adminOn: boolean;
  sessions: ReadonlyArray<SessionHarness>;
  opener: HTMLElement | null;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"set" | "maint">("set");
  const closed = useRef(onClose);
  closed.current = onClose;
  const r = state.data?.reporters.find((x) => x.key === reporterKey);
  useEffect(() => {
    if (!r) closed.current();
  }, [r]);
  if (!r) return null;
  const harnesses = harnessesToShow(harnessesOnMachine(sessions, r.key));
  const how = (want: string) => optionHow(want, harnesses);
  const close = () => {
    onClose();
    opener?.focus();
  };
  return (
    <Modal titleId="brainDlgTitle" title={`Memories on ${r.machine}`} sub={r.os ?? undefined} onClose={close} className="sm" wrapClass="adminv">
      <div className="tabs" role="tablist" aria-label={`Memories on ${r.machine}`}>
        {(
          [
            ["set", "Settings"],
            ["maint", "Maintainer"],
          ] as const
        ).map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`brain-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="brain-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                const next = id === "set" ? "maint" : "set";
                setTab(next);
                document.getElementById(`brain-tab-${next}`)?.focus();
                e.preventDefault();
              }
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div className="sbody" id="brain-panel" role="tabpanel" aria-labelledby={`brain-tab-${tab}`}>
        <Alerts r={r} adminOn={adminOn} how={how} />
        {tab === "set" ? <SettingsTab r={r} adminOn={adminOn} state={state} /> : <MaintainerTab r={r} adminOn={adminOn} state={state} />}
        {state.err && (
          <div className="err" role="alert">
            {state.err}
          </div>
        )}
        <p className="vh" role="status">
          {state.said}
        </p>
      </div>
    </Modal>
  );
}
