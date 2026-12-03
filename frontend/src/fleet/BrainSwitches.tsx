// My reporters > Brain (#1395, SPEC 13.1 and 13.8, mockup/podium-my-reporters-brain.html): for each of the person's reporters the mode of the brain, `off` until they turn it on, and for a maintainer
// whether a reporter's agents may act as maintainer in one project, off until they allow it. The machine has the last word: a session does the lowest of the Admin's switch, the machine's own
// `brain` option and this mode, so a browser alone never turns on more than the machine allows. It is the person's own data; the Admin sees none of it.
import { useCallback, useEffect, useState } from "react";
import { BRAIN_MODES, lowerBrainMode, type BrainMode } from "../../../plugin/core/protocol";
import { Panel, Section } from "./admin/Page";
import { Segmented } from "./components/PeerRights";
import type { BrainAccess, BrainReporter, BrainSwitchesApi } from "./respondApi";

const WORD: Record<BrainMode, string> = { off: "Off", sync: "Sync", memory: "Memory" };
const OPTIONS = BRAIN_MODES.map((m) => ({ id: m, label: WORD[m] }));

/** What the mode does, in plain words, for the one that is chosen. */
const MODE_TEXT: Record<BrainMode, string> = {
  off: "Agents there have no memory tools. The harness keeps its own memory.",
  sync: "Agents ask for memories with a tool. The harness keeps its own memory.",
  memory: "The brain takes the place of the harness's own memory: summaries load when a session starts and every prompt is searched.",
};

/** Why the mode chosen is not what the sessions do, or null when it is. */
export function whyNot(adminOn: boolean, r: BrainReporter): string | null {
  if (r.mode === "off") return null;
  if (!adminOn) return "Your Admin has turned the brain off.";
  if (r.option === null) return "This machine has not said what it allows yet. Its reporter may be older than the brain.";
  if (r.option === "off") return "This machine has not allowed the brain. Only the machine can: set its brain option.";
  if (lowerBrainMode(r.option, r.mode) !== r.mode) return `This machine allows only ${WORD[r.option]}.`;
  return null;
}

export function BrainSwitches({ api, on, brainOn }: { api: BrainSwitchesApi; on: boolean; brainOn: boolean }) {
  const [data, setData] = useState<BrainAccess | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [err, setErr] = useState("");
  const [said, setSaid] = useState("");

  const reload = useCallback(async () => {
    try {
      setData(await api.access());
      setLoadErr("");
    } catch (e) {
      setLoadErr(e instanceof Error && e.message ? e.message : "the server did not answer");
    }
  }, [api]);

  // Read again when the Admin turns the brain on or off, and every few seconds while the page is open, as the rest of this page is.
  useEffect(() => {
    if (!on) return;
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, 10_000);
    return () => clearInterval(t);
  }, [on, brainOn, reload]);

  const setMode = async (r: BrainReporter, mode: BrainMode) => {
    setErr("");
    setSaid(`Brain on ${r.machine}: ${WORD[mode]}.`);
    setData((d) => d && { ...d, reporters: d.reporters.map((x) => (x.key === r.key ? { ...x, mode } : x)) });
    try {
      await api.setMode(r.key, mode);
    } catch (e) {
      setErr(`Could not save the change: ${e instanceof Error && e.message ? e.message : "the server did not answer"}. Nothing changed.`);
    }
    await reload();
  };

  const setAgent = async (r: BrainReporter, project: { id: number; name: string }, allow: boolean) => {
    setErr("");
    setSaid(`Agents on ${r.machine} may act as maintainer in ${project.name}: ${allow ? "On" : "Off"}.`);
    setData((d) => d && { ...d, agents: allow ? [...d.agents, { reporterKey: r.key, projectId: project.id }] : d.agents.filter((a) => !(a.reporterKey === r.key && a.projectId === project.id)) });
    try {
      await api.setAgent(r.key, project.id, allow);
    } catch (e) {
      setErr(`Could not save the change: ${e instanceof Error && e.message ? e.message : "the server did not answer"}. Nothing changed.`);
    }
    await reload();
  };

  if (!on) return null;
  const reporters = data?.reporters ?? [];
  return (
    <Section id="pm-brain-h" title="Brain" help="What each machine's agents may do with the brain. Off until you turn it on, and the machine's own brain option must allow it too.">
      <Panel>
        {!data && loadErr && (
          <div className="errbox" role="alert">
            Could not load the brain's switches: {loadErr}. It tries again by itself every few seconds.
          </div>
        )}
        {!data && !loadErr && <div className="hint">Loading…</div>}
        {data && !brainOn && (
          <div className="callout notice" role="status" data-testid="brain-admin-off">
            <div>
              <b>Your Admin has turned the brain off.</b> Nothing is deleted, and your choices are kept.
            </div>
          </div>
        )}
        {data && reporters.length === 0 && <p className="hint">A machine shows here once it reports with your name.</p>}
        {data && reporters.length > 0 && (
          <div className="tw2">
            <table className="bt" aria-label="The brain on your reporters" data-testid="brain-table">
              <thead>
                <tr>
                  <th scope="col">Machine</th>
                  <th scope="col">Machine allows</th>
                  <th scope="col">Your mode</th>
                  <th scope="col">Sessions do</th>
                </tr>
              </thead>
              <tbody>
                {reporters.map((r) => {
                  const why = whyNot(brainOn, r);
                  return (
                    <tr key={r.key} data-testid="brain-row" data-machine={r.machine}>
                      <td className="name" title={r.key}>{r.machine}</td>
                      <td className="mm-c" data-l="Machine allows" data-testid="brain-option">{r.option === null ? "Not said" : WORD[r.option]}</td>
                      <td className="mm-c" data-l="Your mode">
                        <Segmented label={`Brain on ${r.machine}`} options={OPTIONS} value={r.mode} onChange={(m) => void setMode(r, m)} />
                        <p className="hint">{MODE_TEXT[r.mode]}</p>
                      </td>
                      <td className="mm-c" data-l="Sessions do" data-testid="brain-effective">
                        <b>{WORD[brainOn ? r.effective : "off"]}</b>
                        {why && <p className="hint">{why}</p>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data && data.projects.length > 0 && reporters.length > 0 && (
          <>
            <h3>Agent may act as maintainer</h3>
            <p className="hint">You maintain these projects. Letting a machine's agents act as maintainer is off until you turn it on, for one machine and one project. An agent never approves a request from its own person, and each act is logged with the agent and you.</p>
            <div className="tw2">
              <table className="bt" aria-label="Agents that may act as maintainer" data-testid="brain-agents">
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Machine</th>
                    <th scope="col">Agents may act</th>
                  </tr>
                </thead>
                <tbody>
                  {data.projects.flatMap((p) =>
                    reporters.map((r) => {
                      const allowed = data.agents.some((a) => a.reporterKey === r.key && a.projectId === p.id);
                      const id = `pm-agent-${p.id}-${r.key.replaceAll(/[^\w-]/g, "_")}`;
                      return (
                        <tr key={id}>
                          <td className="name">{p.name}</td>
                          <td className="mm-c" data-l="Machine">{r.machine}</td>
                          <td className="mm-c" data-l="Agents may act">
                            <div className="sw">
                              <button type="button" role="switch" aria-checked={allowed} aria-labelledby={`${id}-n ${id}-s`} onClick={() => void setAgent(r, p, !allowed)} />
                              <span id={`${id}-s`}>{allowed ? "On" : "Off"}</span>
                            </div>
                            <span id={`${id}-n`} hidden>
                              Agents on {r.machine} may act as maintainer in {p.name}:
                            </span>
                          </td>
                        </tr>
                      );
                    }),
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
        <div className="pm-note">
          {err && (
            <div className="err" role="alert">
              {err}
            </div>
          )}
          <p className="hint">A session does the lowest of your Admin's switch, the machine's own brain option and your mode (Off, then Sync, then Memory). A session with no person behind it never has the brain.</p>
          <p className="vh" role="status">
            {said}
          </p>
        </div>
      </Panel>
    </Section>
  );
}
