import { useCallback, useState } from "react";
import { readJson, writeJson } from "./storage";
import type { FleetState } from "./store";

// How often the fleet page redraws from new data and moves its clock (#138). The server's events still arrive as
// they do; the page just shows the newest state once per interval to keep the GPU load down.

/** The intervals offered, in seconds; the first is the default. */
export const UPDATE_CHOICES = [2, 5, 10, 20, 30, 60] as const;
export const UPDATE_KEY = "podium.updateEvery";

/** The viewer's interval from localStorage, 2 s when there is none or it is not one of the six. */
export function readUpdateEvery(): number {
  const v = readJson<unknown>(UPDATE_KEY, UPDATE_CHOICES[0]);
  return (UPDATE_CHOICES as readonly unknown[]).includes(v) ? (v as number) : UPDATE_CHOICES[0];
}

export function writeUpdateEvery(every: number): void {
  writeJson(UPDATE_KEY, every);
}

/** The stored interval and a setter that saves it, the way useShortcuts keeps the Shortcuts switch. */
export function useUpdateEvery(): [number, (every: number) => void] {
  const [every, setEvery] = useState(readUpdateEvery);
  const set = useCallback((next: number) => {
    setEvery(next);
    writeUpdateEvery(next);
  }, []);
  return [every, set];
}

/**
 * True when `next` holds something the viewer should not wait for: a change of connection phase, a change to the wall settings or flags or a session that left, a session that
 * starts waiting for them or goes stale, or an agent that has newly failed. Everything else waits for the interval.
 */
export function isUrgentChange(held: FleetState, next: FleetState): boolean {
  if (held === next) return false;
  if (held.phase !== next.phase) return true;
  // Chat reads again at once on a signal, not at the next redraw tick (#1034).
  if (held.chatRev !== next.chatRev) return true;
  // Who reads a person's sessions is told at once too: the notice is the person's guard (#1073, #1074).
  if (held.readsRev !== next.readsRev) return true;
  if (held.replayRev !== next.replayRev) return true;
  // The brain's switches changed (#1395): My reporters reads them again at once.
  if (held.brainAccessRev !== next.brainAccessRev) return true;
  // A memory changed (#1402): My memories asks again at once.
  if (held.brainRev !== next.brainRev) return true;
  // A credential was replaced or first used (#1434): My reporters reads its notices at once.
  if (held.credentialsRev !== next.credentialsRev) return true;
  // A change to a group's channel was told or acknowledged (#1488): the corner reads its notices at once.
  if (held.groupNoticesRev !== next.groupNoticesRev) return true;
  // An access change or an Admin's read of a group channel was told (#1433): the corner reads its notices at once.
  if (held.accessNoticesRev !== next.accessNoticesRev) return true;
  // The viewer's own clicks (close a notice, remove a session, show or hide background sessions) come back as these.
  if (held.wall !== next.wall || held.features !== next.features || Object.keys(held.gone).length !== Object.keys(next.gone).length) return true;
  for (const s of Object.values(next.sessions)) {
    const before = held.sessions[s.id];
    if ((s.status === "waiting" || s.status === "stale") && before?.status !== s.status) return true;
    for (const a of s.agents) {
      if (a.failure && !before?.agents.find((b) => b.id === a.id)?.failure) return true;
    }
  }
  return false;
}
