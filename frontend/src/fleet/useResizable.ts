// Resizable side panels (SPEC 8.1): drag, arrow keys (16 px, Shift 48 px), double-click or Home to
// reset, widths remembered. The main column never gets narrower than MIN_MAIN. The wall's rail and
// side panel share one hook; Chat's right panel (#1036) is a panel of its own, beside Chat's list.
import { useCallback, useEffect, useState } from "react";
import { readJson, writeJson } from "./storage";

export type Panel = "rail" | "side" | "chat";
export const LIMITS: Record<Panel, [number, number]> = { rail: [180, 440], side: [260, 700], chat: [260, 700] };
const DEFAULTS: Record<Panel, number> = { rail: 252, side: 340, chat: 300 };
const PANELS: Panel[] = ["rail", "side", "chat"];
/** The panel that shares a row with each, whose width the main column also gives up: the wall's two, and none for Chat's. */
const OTHER: Record<Panel, Panel | null> = { rail: "side", side: "rail", chat: null };
const MIN_MAIN = 420;
const STEP = 16;
const BIG_STEP = 48;
const KEY = "podium.panels";

type Widths = Partial<Record<Panel, number>>;

/** Clamps a width to its panel's limits and to what leaves the main column MIN_MAIN wide. */
export function clampWidth(panel: Panel, w: number, containerWidth: number, otherWidth: number): number {
  const [min, max] = LIMITS[panel];
  if (!Number.isFinite(w)) w = DEFAULTS[panel];
  const room = containerWidth > 0 ? containerWidth - otherWidth - MIN_MAIN : max;
  return Math.round(Math.max(min, Math.min(max, room, w)));
}

/** The width a key press asks for, or null for keys that do not resize. `Home` resets (returns undefined). */
export function keyWidth(panel: Panel, key: string, shift: boolean, current: number): number | null | undefined {
  if (key === "Home" || key === "Escape") return undefined;
  const dir = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  if (!dir) return null;
  // The rail grows to the right; a panel on the right grows to the left.
  return current + (panel === "rail" ? dir : -dir) * (shift ? BIG_STEP : STEP);
}

export interface Resizable {
  widths: Widths;
  /** The width shown now: the chosen one or the default. */
  width: (p: Panel) => number;
  set: (p: Panel, w: number, save: boolean) => void;
  reset: (p: Panel) => void;
}

/** Writes one panel's width (or forgets it) over what is stored, so two hooks on one page never put back each other's old widths. */
function store(p: Panel, w: number | undefined): void {
  const { [p]: _was, ...rest } = readJson<Widths>(KEY, {}) ?? {};
  writeJson(KEY, w === undefined ? rest : { ...rest, [p]: w });
}

/**
 * `reserve` is width in the container that is not the panels' or the main column's (Chat's list beside its thread), so the main column keeps MIN_MAIN of what is left.
 */
export function useResizable(container: () => HTMLElement | null, reserve: () => number = () => 0): Resizable {
  const [widths, setWidths] = useState<Widths>(() => {
    const v = readJson<Widths>(KEY, {});
    const out: Widths = {};
    for (const p of PANELS) {
      const n = v && typeof v[p] === "number" ? v[p] : undefined;
      if (n !== undefined) out[p] = Math.max(LIMITS[p][0], Math.min(LIMITS[p][1], n));
    }
    return out;
  });

  const width = useCallback((p: Panel) => widths[p] ?? DEFAULTS[p], [widths]);

  const otherOf = useCallback((p: Panel, cur: Widths) => {
    const o = OTHER[p];
    return (o ? (cur[o] ?? DEFAULTS[o]) : 0) + reserve();
  }, [reserve]);

  const set = useCallback(
    (p: Panel, w: number, save: boolean) => {
      setWidths((cur) => {
        const el = container();
        const v = clampWidth(p, w, el?.clientWidth ?? 0, otherOf(p, cur));
        if (save) store(p, v);
        return { ...cur, [p]: v };
      });
    },
    [container, otherOf],
  );

  const reset = useCallback((p: Panel) => {
    setWidths((cur) => {
      const { [p]: _gone, ...rest } = cur;
      store(p, undefined);
      return rest;
    });
  }, []);

  // Keep the stored widths inside the window as it shrinks.
  useEffect(() => {
    const onResize = () => {
      setWidths((cur) => {
        const el = container();
        if (!el) return cur;
        const next: Widths = { ...cur };
        for (const p of PANELS) {
          const v = cur[p];
          if (v !== undefined) next[p] = clampWidth(p, v, el.clientWidth, otherOf(p, cur));
        }
        return next;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [container, otherOf]);

  return { widths, width, set, reset };
}
