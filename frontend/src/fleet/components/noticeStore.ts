// What the corner, the notifications area and the list read (#1506, #1547): every notice raised right now, whether the list is open, and the short status line. It is
// held outside React so a place far from the corner needs no provider. The sources that must show on every page are mounted once, above the route switch
// (Console.tsx), so a notice does not depend on the page it concerns being open.
import { useEffect, useId, useSyncExternalStore, type ReactNode } from "react";

export type Severity = "info" | "warn" | "crit";

/** One notice. `id` is unique within the place that raises it. */
export interface CornerNotice {
  id: string;
  severity: Severity;
  /** The notice's name: what the X says it closes ("Close notice: <name>", with " (stays in the list)" after it when the X only puts the card away). */
  name: string;
  body: ReactNode;
  /** Controls after the text: a link or a small button. */
  actions?: ReactNode;
  /** What the X does for a notice that needs no action from the person: dismisses it. A notice with `onAck`, `stays` or `decide` needs them, so its X only puts the card away and this is not called. Without it the X puts the card away too. */
  onClose?: () => void;
  closeLabel?: string;
  /** The Acknowledge button, for an event the person is told of once. */
  onAck?: () => void;
  /** A notice that cannot be dismissed (#1547): this line says how long it stays. It has an X that only puts the card away (#1657) and no Acknowledge. */
  stays?: string;
  testId?: string;
  /** Its link leads to something the person must decide (#1683, Q23): it never folds, and its X only puts the card away. */
  decide?: boolean;
  /** It tells the person something they still have to do (rotate a purged secret): it never folds or goes, and only its X ends it (#1683). */
  keeps?: boolean;
  /** When it happened, where the server says. Without it, the time the console first saw it. */
  at?: number;
  /** The answer to something the person just did, so the popup shows it at once, as it does a new critical notice. */
  reply?: boolean;
}

export interface Entry extends CornerNotice {
  key: string;
  at: number;
  /** A confirmation of what the person just did (`raiseNotice`): with no action it goes once shown long enough, with one it folds (#1683, Q22). */
  confirm: boolean;
  /** Out of the corner after its wait, still in the list and the area's count (#1683): not dismissed, and it does not come back to the corner. */
  folded: boolean;
}

/** Whether the person still owes this notice something: an Acknowledge, a live read, or a decision. */
export const needsPerson = (n: CornerNotice): boolean => Boolean(n.onAck || n.stays || n.decide);

/** Whether the notice leaves the corner by itself after `FOLD_MS` on screen: Info that needs nothing from the person. Warning and Critical stay. */
export const folds = (n: CornerNotice): boolean => n.severity === "info" && !needsPerson(n) && !n.keeps;

/** How long such a notice is on screen before it folds or goes; it waits while the pointer or focus is on it (WCAG 2.2.1). */
export const FOLD_MS = 10_000;

/** A notice as a place holds it: a raised one has its turn, so a second press of the same thing is a new notice. */
type Held = CornerNotice & { turn?: number };

const RANK: Record<Severity, number> = { crit: 0, warn: 1, info: 2 };

// A place's notices go when it unmounts. A raised notice (`raiseNotice`) has no place: it stays until it is dropped.
const sources = new Map<string, readonly Held[]>();
const seen = new Map<string, number>();
const folded = new Set<string>();
let turns = 0;
const listeners = new Set<() => void>();
let snapshot: readonly Entry[] = [];
let listOpen = false;
let status: string | null = null;
let statusTimer: ReturnType<typeof setTimeout> | undefined;

const emit = () => {
  for (const l of listeners) l();
};

function rebuild() {
  const next: Entry[] = [];
  const live = new Set<string>();
  const now = Date.now();
  for (const [source, items] of sources) {
    for (const n of items) {
      const key = n.turn === undefined ? `${source}|${n.id}` : `${source}|${n.id}|${n.turn}`;
      live.add(key);
      if (!seen.has(key)) seen.set(key, now);
      next.push({ ...n, key, at: n.at ?? seen.get(key)!, confirm: n.turn !== undefined, folded: folded.has(key) });
    }
  }
  for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);
  for (const key of folded) if (!live.has(key)) folded.delete(key);
  // The most severe first, then the newest; notices of the same moment keep the order their place gave them.
  snapshot = next.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => RANK[a.severity] - RANK[b.severity] || b.at - a.at || i - j).map(([e]) => e);
  emit();
}

/** Hands the notices a place has right now to the corner, each time it draws; they go when it unmounts. */
export function useCornerNotices(items: readonly CornerNotice[]): void {
  const source = useId();
  useEffect(() => {
    if (!items.length && !sources.has(source)) return;
    if (items.length) sources.set(source, items);
    else sources.delete(source);
    rebuild();
  });
  useEffect(
    () => () => {
      if (sources.delete(source)) rebuild();
    },
    [source],
  );
}

const RAISED = "raised:";

const lives = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * A notice that outlives the component that raised it: it stays until `dropNotice`, the end of `lifeMs` where one is given (what an Admin read, which must not outlast Admin),
 * a change of who is signed in, or the console goes.
 */
export function raiseNotice(notice: CornerNotice, lifeMs?: number): void {
  clearTimeout(lives.get(notice.id));
  if (lifeMs !== undefined) lives.set(notice.id, setTimeout(() => dropNotice(notice.id), lifeMs));
  sources.set(RAISED + notice.id, [{ ...notice, turn: ++turns }]);
  rebuild();
}

export function dropNotice(id: string): void {
  clearTimeout(lives.get(id));
  lives.delete(id);
  if (sources.delete(RAISED + id)) rebuild();
}

/** Takes a notice out of the corner and leaves it in the list and the area's count. Nothing is dismissed and nothing is recorded. */
export function foldNotice(key: string): void {
  folded.add(key);
  rebuild();
}

export function setListOpen(open: boolean): void {
  if (listOpen === open) return;
  listOpen = open;
  emit();
}

/** The short status line (SPEC 8.1) for what a notice's own control could not do: errors are never notices. It clears itself after 6 seconds. */
export function sayStatus(message: string): void {
  clearTimeout(statusTimer);
  status = message;
  statusTimer = setTimeout(() => {
    status = null;
    emit();
  }, 6000);
  emit();
}

/** The console is going, or who is signed in has changed: forget what was only for the one before. */
export function resetNoticeBoard(): void {
  clearTimeout(statusTimer);
  status = null;
  listOpen = false;
  folded.clear();
  for (const source of [...sources.keys()]) if (source.startsWith(RAISED)) dropNotice(source.slice(RAISED.length));
  rebuild();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const useNotices = (): readonly Entry[] => useSyncExternalStore(subscribe, () => snapshot);
export const useListOpen = (): boolean => useSyncExternalStore(subscribe, () => listOpen);
export const useStatusLine = (): string | null => useSyncExternalStore(subscribe, () => status);
