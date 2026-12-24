// Which of the left pane, right pane and top bar are collapsed, and wall mode. The flags are kept in
// localStorage apart from the saved widths (useResizable), so expanding a pane returns it to its width.
// Wall mode collapses all three without touching the saved flags, so leaving it restores them, and a
// reload comes back out of it.
import { useCallback, useState } from "react";
import { readJson, writeJson } from "./storage";

type Pane = "left" | "right" | "top";
type Collapsed = Record<Pane, boolean>;
/** The console page the flags belong to: each keeps its own. */
export type PanesPage = "fleet" | "board" | "reporters" | "memories" | "usage" | "chat";
const ALL: Collapsed = { left: true, right: true, top: true };
const FLEET_OPEN: Collapsed = { left: false, right: false, top: false };
/** The board (#346), My reporters (#446), My memories (#1402), My usage (#726) and Chat (#1034) open with both side panels collapsed, so the page gets the width. */
const SIDES_SHUT: Collapsed = { left: true, right: true, top: false };
const PAGES: Record<PanesPage, { key: string; fallback: Collapsed }> = {
  fleet: { key: "podium.collapsed", fallback: FLEET_OPEN },
  board: { key: "podium.collapsed.board", fallback: SIDES_SHUT },
  reporters: { key: "podium.collapsed.reporters", fallback: SIDES_SHUT },
  memories: { key: "podium.collapsed.memories", fallback: SIDES_SHUT },
  usage: { key: "podium.collapsed.usage", fallback: SIDES_SHUT },
  chat: { key: "podium.collapsed.chat", fallback: SIDES_SHUT },
};

function load(page: PanesPage): Collapsed {
  const { key, fallback } = PAGES[page];
  const v = readJson<Partial<Record<Pane, unknown>> | null>(key, null);
  const flag = (p: Pane) => (typeof v?.[p] === "boolean" ? (v[p] as boolean) : fallback[p]);
  return { left: flag("left"), right: flag("right"), top: flag("top") };
}

export interface Panes {
  /** What is collapsed right now: wall mode collapses everything. */
  collapsed: Collapsed;
  wall: boolean;
  toggle: (pane: Pane) => void;
  enterWall: () => void;
  exitWall: () => void;
}

export function usePanes(page: PanesPage = "fleet"): Panes {
  const [savedBy, setSavedBy] = useState<Record<PanesPage, Collapsed>>(() => ({ fleet: load("fleet"), board: load("board"), reporters: load("reporters"), memories: load("memories"), usage: load("usage"), chat: load("chat") }));
  const saved = savedBy[page];
  const [wall, setWall] = useState(false);

  const save = useCallback(
    (next: Collapsed) => {
      setSavedBy((cur) => ({ ...cur, [page]: next }));
      writeJson(PAGES[page].key, next);
    },
    [page],
  );

  const toggle = useCallback(
    (pane: Pane) => {
      if (wall) {
        // Opening a pane from its edge tab ends wall mode and restores the saved flags, with that pane open.
        setWall(false);
        save({ ...saved, [pane]: false });
        return;
      }
      save({ ...saved, [pane]: !saved[pane] });
    },
    [wall, saved, save],
  );

  const enterWall = useCallback(() => setWall(true), []);
  const exitWall = useCallback(() => setWall(false), []);

  return { collapsed: wall ? ALL : saved, wall, toggle, enterWall, exitWall };
}

const PLAN_FOLD_KEY = "podium.planFiles.collapsed";

/** Whether the orchestrator page's Plan / Files column is folded away (#604). One flag for every orchestrator, kept apart from the panes'; only a stored true folds it. */
export function usePlanFolded(): [boolean, () => void] {
  const [folded, setFolded] = useState(() => readJson<unknown>(PLAN_FOLD_KEY, false) === true);
  const toggle = useCallback(() => {
    setFolded(!folded);
    writeJson(PLAN_FOLD_KEY, !folded);
  }, [folded]);
  return [folded, toggle];
}
