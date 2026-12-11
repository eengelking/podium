// What a project's page and its memories say about the project itself (#1404, SPEC 13.3 and 13.8, mockup/podium-align-project-requests.html sheets 6c and 7): that it has no maintainer, the ask to maintain and its
// withdrawal, how many requests wait, and how many memories flags hold back. Counts, names and states: never a memory's text. The page reads it again each time the stream's `brain` counter moves.
import { useCallback, useState } from "react";
import { IconClock } from "./components/Icons";
import { hashOf, plural, refusalOf, useLive } from "./memoriesView";
import { dayWords } from "./requestParts";
import type { ProjectState, RequestsApi } from "./respondApi";

/** The project's page data, or null while it is not read, which is also what a refused read leaves: the page then shows only what it knew before (the list of memories stands on its own). */
export function useProjectState(api: RequestsApi | undefined, projectId: number | null, rev: number): { state: ProjectState | null; reload: () => Promise<void>; set: (s: ProjectState) => void } {
  const [state, setState] = useState<ProjectState | null>(null);
  const load = useCallback(async () => {
    if (!api || projectId === null) return;
    try {
      setState(await api.project(projectId));
    } catch {
      setState(null);
    }
  }, [api, projectId]);
  const reload = useLive(rev, load, String(projectId));
  return { state, reload, set: setState };
}

/** The names that decide, "Priya Raman and Sam Okafor", for the sentences that say who is told. */
export const decidersOf = (s: ProjectState | null): string[] => s?.maintainers.names ?? [];

/** The bar for a project with no maintainer, said to its members and to the Admins in their own words. */
export function NoMaintainerBar({ state }: { state: ProjectState }) {
  if (!state.noMaintainer) return null;
  if (state.you.admin) {
    return (
      <div className="warnbar" role="status" data-testid="no-maintainer">
        <span className="tx">
          <b>No maintainer.</b> {plural(state.requests.pending, "request", "requests")} wait{state.requests.pending === 1 ? "s" : ""} until you appoint one. Notices about this project go to its members and the other Admins.
        </span>
        <a className="btn sm" href="#/admin/projects">
          Appoint a maintainer
        </a>
      </div>
    );
  }
  return (
    <div className="warnbar" role="status" data-testid="no-maintainer">
      <span className="tx">
        <b>This project has no maintainer.</b> Requests wait until an Admin appoints one. You can still send them. Notices about this project go to its members and to the Admins.
      </span>
    </div>
  );
}

/** Ask to maintain, and Withdraw ask once it is made: a member asks on any project they belong to, and asking changes nobody's role. Only an Admin appoints. */
export function AskToMaintain({ api, state, onChanged, onSaid }: { api: RequestsApi; state: ProjectState; onChanged: (s: ProjectState) => void; onSaid?: (said: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!state.you.canAsk || state.you.maintainer) return null;
  const waiting = state.ask.state === "waiting" ? state.ask : null;
  const small = !state.noMaintainer;
  const act = async (make: boolean) => {
    setBusy(true);
    setErr("");
    try {
      const r = make ? await api.ask(state.project.id) : await api.withdrawAsk(state.project.id);
      onChanged({ ...state, ask: r.ask });
      onSaid?.(make ? "Asked." : "Your ask is withdrawn.");
    } catch (e) {
      setErr(`${make ? "Not asked" : "Not withdrawn"}. ${refusalOf(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const hint = state.noMaintainer ? "Tells the Admins you want to maintain this project." : "Ask to maintain tells the maintainers and the Admins you want to maintain this project.";
  return (
    <>
      <span className="mm-askrow" data-testid="ask-row">
        {waiting ? (
          <>
            <button type="button" className={small ? "btn sm" : "btn"} disabled={busy} onClick={() => void act(false)}>
              Withdraw ask
            </button>
            <span className="badge soon mm-wrapb">
              <IconClock />
              Asked on {dayWords(waiting.askedAt)}. Waiting for {waiting.waitingFor}
            </span>
          </>
        ) : (
          <>
            <button type="button" className={small ? "btn sm" : "btn"} disabled={busy} aria-describedby="ask-hint" onClick={() => void act(true)}>
              Ask to maintain
            </button>
            <span className="hint mm-nomargin" id="ask-hint">
              {hint}
            </span>
          </>
        )}
      </span>
      {err && (
        <div className="mm-ferr" role="alert">
          {err}
        </div>
      )}
    </>
  );
}

/** The line under a member's list: that something is held for review by the maintainers, with a count and no name. */
export function HeldLine({ held }: { held: number }) {
  if (held <= 0) return null;
  return (
    <p className="hint mm-held" role="status" data-testid="held-line">
      {held === 1 ? "1 memory is held for review by the maintainers and is not shown here." : `${held} memories are held for review by the maintainers and are not shown here.`}
    </p>
  );
}

/** Where a project's Requests page is: a maintainer's page of all of them, a member's of their own. */
export function RequestsLink({ state }: { state: ProjectState }) {
  const maintains = state.you.actsAsMaintainer;
  const n = maintains ? state.requests.pending : (state.requests.mine ?? 0);
  return (
    <a className="btn" href={hashOf({ view: "requests", id: state.project.id })} aria-label={maintains ? `Requests, ${n} waiting` : `Your requests, ${n}`} data-testid="requests-link">
      {maintains ? "Requests" : "Your requests"}
      <span className="n mm-count">{n}</span>
    </a>
  );
}
