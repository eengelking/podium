// The right panel of a Chat conversation (#1036, #1608, mockup/podium-align-chat.html section 2, D19 to D22, Q13, A12, A14): one panel with three fixed tabs, Members (the default), Pinned and Thread, the X that
// closes it, and a divider with a visible grip that resizes it by pointer or keyboard. The tab row shows left and right arrows only when its tabs do not fit. At 760 px and under the
// panel is a sheet over the conversation, the whole width, with no divider. Escape closes it, unless something else used that Escape (the message box's @ list, or the divider,
// which resets its width).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { useResizable } from "../useResizable";
import { ChX } from "./ChatIcons";
import { ResizeHandle } from "./ResizeHandle";

export type SideTab = "members" | "pinned" | "thread";

/** A chevron that points down; the arrows turn it to point left and right. */
const Chev = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M3.5 6l4.5 4.5L12.5 6" />
  </svg>
);

export interface SidePanelProps {
  /** The panel's id, which the header's members stack and the strip's Show all name in `aria-controls`. */
  id: string;
  /** The conversation's name. */
  label: string;
  tab: SideTab;
  onTab: (t: SideTab) => void;
  /** Closes the panel; the focus goes back to what opened it. */
  onClose: () => void;
  /** The Members view and its count, or null where the viewer has no member list (an Admin reading a channel from outside), which then has Pinned and Thread. */
  members: { count: number; view: ReactNode } | null;
  /** The Pinned view and how many pins there are (null before the first read). */
  pinned: { count: number | null; view: ReactNode };
  /** The Thread view (#1608, D22): one tab for every thread, with no count, no label of a thread and no X. Before a thread is open it says how to open one. */
  thread: { view: ReactNode };
}

const LABEL: Record<SideTab, string> = { members: "Members", pinned: "Pinned", thread: "Thread" };

export function ChatSidePanel(p: SidePanelProps) {
  const aside = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const tabs: SideTab[] = p.members ? ["members", "pinned", "thread"] : ["pinned", "thread"];
  const tab: SideTab = tabs.includes(p.tab) ? p.tab : tabs[0]!;
  const container = useCallback(() => aside.current?.closest<HTMLElement>(".ch-split") ?? null, []);
  // Chat's list of conversations shares the row: the conversation keeps its minimum beside both.
  const reserve = useCallback(() => container()?.querySelector<HTMLElement>(".ch-side")?.offsetWidth ?? 0, [container]);
  const r = useResizable(container, reserve);

  const close = () => {
    p.onClose();
    document.querySelector<HTMLElement>(`[aria-controls="${p.id}"]`)?.focus();
  };
  const closeNow = useRef(close);
  closeNow.current = close;
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      // An Escape something else already used (the message box closing its @ list, the divider resetting) is not this panel's.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      closeNow.current();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);

  // The arrows show only when the tabs do not fit the row (Q13).
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    // The row's room is what it has with the arrows hidden: while they show they take some of it, and measuring what is left would keep them showing for tabs that fit without them.
    const measure = () => {
      let taken = 0;
      el.parentElement?.querySelectorAll<HTMLElement>(".pn-nav").forEach((n) => (taken += n.offsetWidth + 2));
      setOver(el.scrollWidth > el.clientWidth + taken + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tabs.length]);

  const tabId = (t: SideTab) => `${p.id}-tab-${t}`;
  const go = (t: SideTab) => {
    p.onTab(t);
    const b = document.getElementById(tabId(t));
    b?.focus();
    b?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };
  const at = tabs.indexOf(tab);
  // The tab row's own keys, as the Activity window's tabs: Left and Right move, Home and End go to the ends.
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = e.key === "ArrowRight" ? at + 1 : e.key === "ArrowLeft" ? at - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    go(tabs[(next + tabs.length) % tabs.length]!);
  };
  const count = (t: SideTab) => (t === "members" ? (p.members?.count ?? null) : t === "pinned" ? p.pinned.count : null);

  return (
    <>
      <ResizeHandle panel="chat" r={r} container={container} label="Resize the right panel" grip />
      <aside className="ch-mem pn-panel" id={p.id} ref={aside} aria-label={`Right panel of ${p.label}`} data-testid="chat-members" style={{ "--pn-w": `${r.width("chat")}px` } as CSSProperties}>
        <div className="pn-bar">
          {over && (
            <button type="button" className="pn-nav l" aria-label="Earlier tabs" disabled={at <= 0} onClick={() => go(tabs[at - 1]!)}>
              <Chev />
            </button>
          )}
          <div className="tabs pn-tabs" role="tablist" aria-label="Right panel" ref={list}>
            {tabs.map((t) => {
              const n = count(t);
              return (
                <button key={t} type="button" role="tab" id={tabId(t)} aria-selected={t === tab} aria-controls={`${p.id}-view`} tabIndex={t === tab ? 0 : -1} onKeyDown={onKey} onClick={() => p.onTab(t)}>
                  <span className="pn-tl">{LABEL[t]}</span>
                  {n !== null && (
                    <>
                      {" "}
                      <span className="ct">{n}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {over && (
            <button type="button" className="pn-nav r" aria-label="Later tabs" disabled={at >= tabs.length - 1} onClick={() => go(tabs[at + 1]!)}>
              <Chev />
            </button>
          )}
          <button type="button" className="ch-mem-x" aria-label="Close panel" onClick={close}>
            <ChX />
          </button>
        </div>
        <div className="pn-view" role="tabpanel" id={`${p.id}-view`} aria-labelledby={tabId(tab)}>
          {/* The view's own title, for the outline a screen reader walks: the tab says it on screen, and a view's own sections (People, Agents) sit under it. */}
          <h3 className="vh">{LABEL[tab]}</h3>
          {tab === "members" ? p.members?.view : tab === "pinned" ? p.pinned.view : p.thread.view}
        </div>
      </aside>
    </>
  );
}
