import type { ReactNode } from "react";

/**
 * The tabs of the Activity modal (#897, #1428): the feed is Output, the shells and monitors a loop started are Background, and the memory searches the session made are Memory. Memory is only offered where the
 * brain is on and the modal is the orchestrator's, because a search belongs to a session and not to one of its agents.
 */
export type ActivityTab = "output" | "background" | "memory";

export function ActivityTabs(props: { tab: ActivityTab; onTab: (t: ActivityTab) => void; count: number | null; idPrefix: string; memory?: boolean }) {
  const order: ActivityTab[] = props.memory ? ["output", "background", "memory"] : ["output", "background"];
  const tab = (t: ActivityTab, label: string, extra?: ReactNode) => (
    <button
      type="button"
      role="tab"
      id={`${props.idPrefix}-tab-${t}`}
      aria-selected={props.tab === t}
      aria-controls={`${props.idPrefix}-panel`}
      tabIndex={props.tab === t ? 0 : -1}
      onClick={() => props.onTab(t)}
      onKeyDown={(e) => {
        // Arrow keys move between the tabs, as a tab list does, and wrap at the ends.
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const at = order.indexOf(t);
          const next = order[(at + (e.key === "ArrowRight" ? 1 : order.length - 1)) % order.length]!;
          props.onTab(next);
          // Focus follows the selection: the tab that is selected is the one in the tab order.
          document.getElementById(`${props.idPrefix}-tab-${next}`)?.focus();
        }
      }}
    >
      {label}
      {extra}
    </button>
  );
  return (
    <div className="tabs" role="tablist" aria-label="Activity">
      {tab("output", "Output")}
      {tab("background", "Background", props.count !== null && props.count > 0 ? <span className="ct">{props.count}</span> : null)}
      {props.memory && tab("memory", "Memory")}
    </div>
  );
}
