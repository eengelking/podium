// One notice as the popup and the list draw it (#1506, #1547): the severity's shape, word and color, the time, the text, and its own controls.
import { useEffect, useRef, type ReactNode } from "react";
import { IconCritical, IconInfo, IconWarn } from "./Icons";
import type { Entry, Severity } from "./noticeStore";

export const SEVERITY_WORD: Record<Severity, string> = { crit: "Critical", warn: "Warning", info: "Info" };
export const SEVERITY_ICON: Record<Severity, () => ReactNode> = { crit: () => <IconCritical />, warn: () => <IconWarn />, info: () => <IconInfo /> };

/** The time of day, with the day before it for a notice of another day (the server keeps some for a month). */
function when(t: number, now = new Date()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

export function NoticeCard({
  n,
  live = false,
  onHold,
}: {
  n: Entry;
  /** The notice has just arrived where the person is: it is announced, a critical one as an alert. A notice paged to or listed is not announced again. */
  live?: boolean;
  /** The pointer or focus came on the notice, or left it: a notice that clears itself waits (WCAG 2.2.1). */
  onHold: (key: string, held: boolean) => void;
}) {
  // Pointer and focus are tracked apart: a pointer leaving must not release a focused notice.
  const over = useRef({ pointer: false, focus: false });
  const hold = useRef(onHold);
  hold.current = onHold;
  const set = (k: "pointer" | "focus", v: boolean) => {
    over.current[k] = v;
    hold.current(n.key, over.current.pointer || over.current.focus);
  };
  // A notice that leaves the screen is held by nothing.
  useEffect(() => () => hold.current(n.key, false), [n.key]);
  const word = SEVERITY_WORD[n.severity];
  const dismiss = n.stays ? undefined : n.onClose;
  const ack = n.stays ? undefined : n.onAck;
  return (
    <section
      className={`cnote ${n.severity}`}
      role={live ? (n.severity === "crit" ? "alert" : "status") : "group"}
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
      {SEVERITY_ICON[n.severity]()}
      <div className="sev">
        <span>{word}</span>
        <time dateTime={new Date(n.at).toISOString()}>{when(n.at)}</time>
        {dismiss && (
          <button type="button" className="x" aria-label={n.closeLabel ?? `Close notice: ${n.name}`} onClick={dismiss}>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M2 2l8 8M10 2l-8 8" />
            </svg>
          </button>
        )}
      </div>
      <p>{n.body}</p>
      {(n.actions || ack || n.stays) && (
        <div className="acts">
          {n.actions}
          {ack && (
            <button type="button" className="btn sm" onClick={ack} title="Podium records that you acknowledged it">
              Acknowledge
            </button>
          )}
          {n.stays && <span className="cstays">{n.stays}</span>}
        </div>
      )}
    </section>
  );
}
