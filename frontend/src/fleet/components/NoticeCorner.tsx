// The one notice in the lower-right corner (#1506, rule 14 of #1391, mockup/podium-group-channels.html "Lower-right notice"). Every place that has a notice for the
// person hands its notices to `useCornerNotices` and `NoticeCorner` draws them, so a notice never has a place of its own. Three severities, each a shape, a word and a
// color; the most severe first, then the newest; three shown and the rest behind a count; a critical notice stays until it is dismissed. Errors and connection problems
// are not notices and never come through here (SPEC 8.1).
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { IconCritical, IconInfo, IconWarn } from "./Icons";

type Severity = "info" | "warn" | "crit";

/** One notice. `id` is unique within the place that raises it. */
export interface CornerNotice {
  id: string;
  severity: Severity;
  /** The notice's name: what the X says it closes ("Close notice: <name>"). */
  name: string;
  body: ReactNode;
  /** Controls after the text: a link or a small button. */
  actions?: ReactNode;
  /** The X. A notice with neither this nor `onAck` goes only when its place stops raising it. */
  onClose?: () => void;
  closeLabel?: string;
  /** The Acknowledge button, for an event the person is told of once. */
  onAck?: () => void;
  testId?: string;
  /** The notice clears itself after this long, and waits while the pointer or focus is on it (WCAG 2.2.1). Never for a critical notice. */
  autoHideMs?: number;
  onExpire?: () => void;
}

/** What is drawn at most before "Show all N". */
const SHOWN = 3;

const RANK: Record<Severity, number> = { crit: 0, warn: 1, info: 2 };
const WORD: Record<Severity, string> = { crit: "Critical", warn: "Warning", info: "Info" };
const ICON: Record<Severity, () => ReactNode> = { crit: () => <IconCritical />, warn: () => <IconWarn />, info: () => <IconInfo /> };

interface Entry extends CornerNotice {
  key: string;
  at: number;
}

// The notices of every place that raises one, held outside React so a place far from the corner needs no provider. A place's notices go when it unmounts.
const sources = new Map<string, readonly CornerNotice[]>();
const seen = new Map<string, number>();
const listeners = new Set<() => void>();
let snapshot: readonly Entry[] = [];

function rebuild() {
  const next: Entry[] = [];
  const live = new Set<string>();
  const now = Date.now();
  for (const [source, items] of sources) {
    for (const n of items) {
      const key = `${source}|${n.id}`;
      live.add(key);
      if (!seen.has(key)) seen.set(key, now);
      next.push({ ...n, key, at: seen.get(key)! });
    }
  }
  for (const key of seen.keys()) if (!live.has(key)) seen.delete(key);
  // The most severe first, then the newest; notices first seen together keep the order their place gave them.
  snapshot = next.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => RANK[a.severity] - RANK[b.severity] || b.at - a.at || i - j).map(([e]) => e);
  for (const l of listeners) l();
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

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const time = (t: number): string => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function Note({ n }: { n: Entry }) {
  // Pointer and focus are tracked apart: the timer waits while either is on the notice, so a pointer leaving must not release a focused one.
  const over = useRef({ pointer: false, focus: false });
  const [held, setHeld] = useState(false);
  const set = (k: "pointer" | "focus", v: boolean) => {
    over.current[k] = v;
    setHeld(over.current.pointer || over.current.focus);
  };
  const expire = useRef(n.onExpire);
  expire.current = n.onExpire;
  const after = n.severity === "crit" ? undefined : n.autoHideMs;
  useEffect(() => {
    if (after === undefined || held) return;
    const t = setTimeout(() => expire.current?.(), after);
    return () => clearTimeout(t);
  }, [after, held]);
  const word = WORD[n.severity];
  return (
    <section
      className={`cnote ${n.severity}`}
      role={n.severity === "crit" ? "alert" : "status"}
      aria-label={`${word}: ${n.name}`}
      data-testid={n.testId ?? "corner-notice"}
      data-severity={n.severity}
      onMouseEnter={() => set("pointer", true)}
      onMouseLeave={() => set("pointer", false)}
      onFocus={() => set("focus", true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) set("focus", false);
      }}
    >
      {ICON[n.severity]()}
      <div className="sev">
        <span>{word}</span>
        <time dateTime={new Date(n.at).toISOString()}>{time(n.at)}</time>
        {n.onClose && (
          <button type="button" className="x" aria-label={n.closeLabel ?? `Close notice: ${n.name}`} onClick={n.onClose}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        )}
      </div>
      <p>{n.body}</p>
      {(n.actions || n.onAck) && (
        <div className="acts">
          {n.actions}
          {n.onAck && (
            <button type="button" className="btn sm" onClick={n.onAck} title="Podium records that you acknowledged it">
              Acknowledge
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** The corner itself: render it once inside a `.podium` page. Draws nothing while no place has a notice. */
export function NoticeCorner() {
  const all = useSyncExternalStore(subscribe, () => snapshot);
  const [showAll, setShowAll] = useState(false);
  // Show all lasts only while there is more than three to show, so later arrivals start from three again.
  if (showAll && all.length <= SHOWN) setShowAll(false);
  if (!all.length) return null;
  const shown = showAll ? all : all.slice(0, SHOWN);
  const rest = all.length - shown.length;
  return (
    <div className="corner" role="region" aria-label="Notices">
      {shown.map((n) => (
        <Note key={n.key} n={n} />
      ))}
      {rest > 0 && (
        <div className="cmore">
          <span role="status">
            {rest} more {rest === 1 ? "notice" : "notices"}, less severe or older
          </span>
          <button type="button" className="btn sm" onClick={() => setShowAll(true)}>
            Show all {all.length}
          </button>
        </div>
      )}
    </div>
  );
}
