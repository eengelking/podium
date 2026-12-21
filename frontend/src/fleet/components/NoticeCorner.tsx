// The notifications every page shows (#1506, #1547, mockup/podium-notification-center.html): one notice in the lower-right corner, with a bar of Back, a position and Next under it when there are two or more, and the
// list of all of them over a blurred page. Three severities, each a shape, a word and a color; the most severe first, then the newest. Closing the list and paging
// dismiss nothing, and the X of a notice that still needs the person only closes it where it is shown. Errors and connection problems are not notices and never come through here (SPEC 8.1). The area that opens the list is NoticeDock. Info folds into the list after a wait, a confirmation with nothing to press goes, and the stack yields to menus, dialogs and message boxes (#1683, mockup/podium-align-notices.html).
import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { usePageVisible } from "../usePageVisible";
import { holdBodyClass, pushLayer } from "./layers";
import { NoticeCard, SEVERITY_WORD } from "./NoticeCard";
import { LIST_ID, StatusLine } from "./NoticeDock";
import { dropNotice, FOLD_MS, foldNotice, folds, resetNoticeBoard, setListOpen, useListOpen, useNotices, type Entry } from "./noticeStore";
import { useYield } from "./noticeYield";

/** What the popup shows, worked out from what arrived and left since it last looked. */
interface View {
  /** The notices this was worked out from, and whether the list was open. */
  from: readonly Entry[];
  open: boolean;
  known: ReadonlySet<string>;
  /** The notice in the popup, and where it was, so the one after it takes its place when it goes. */
  key: string | null;
  index: number;
  /** The notices the person closed with their X while they still need them: out of the popup, still in the list and the area, back for a new notice. */
  shut: ReadonlySet<string>;
  /** The shown notice that has just arrived, which is announced. */
  live: string | null;
  /** The arrivals the popup does not show, which are announced by name. */
  said: readonly string[];
}

const START: View = { from: [], open: false, known: new Set(), key: null, index: 0, shut: new Set(), live: null, said: [] };

/** A new notice leaves the one being read in place; a new critical one, or the answer to what the person just did, is shown at once. Either brings the closed ones back. */
function follow(v: View, entries: readonly Entry[], open: boolean): View {
  const arrived = entries.filter((e) => !v.known.has(e.key));
  const jump = arrived.find((e) => e.severity === "crit" || e.reply);
  const shut = arrived.length ? new Set<string>() : new Set([...v.shut].filter((k) => entries.some((e) => e.key === k)));
  const pool = entries.filter((e) => !shut.has(e.key) && !e.folded);
  let key = v.key;
  let live = open ? null : v.live;
  if (jump) {
    key = jump.key;
    live = open ? null : jump.key;
  } else if (!pool.some((e) => e.key === key)) {
    const next = pool[Math.min(v.index, pool.length - 1)];
    key = next?.key ?? null;
    live = !open && next && arrived.includes(next) ? next.key : null;
  }
  return {
    from: entries,
    open,
    known: new Set(entries.map((e) => e.key)),
    key,
    index: Math.max(0, pool.findIndex((e) => e.key === key)),
    shut,
    live,
    said: arrived.length ? arrived.filter((e) => e.key !== live).map((e) => e.key) : v.said,
  };
}

/** A notice that folds or goes counts down only while the person can see it, and starts again when it comes back. */
function Expiry({ running, entry }: { running: boolean; entry: Entry }) {
  const end = useRef(entry);
  end.current = entry;
  useEffect(() => {
    if (!running) return;
    // A confirmation with nothing to press goes; anything else folds into the list (#1683, Q22).
    const t = setTimeout(() => (end.current.confirm && !end.current.actions ? dropNotice(end.current.id) : foldNotice(end.current.key)), FOLD_MS);
    return () => clearTimeout(t);
  }, [running]);
  return null;
}

/** The popup's height, for the narrow layout to leave room under the page's last line (fleet.css). It is kept while the stack yields, so the page does not move under a person who is typing. */
function usePopupHeight(yields: boolean): (el: HTMLElement | null) => void {
  const [pop, setPop] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (yields) return;
    const root = document.documentElement;
    if (!pop) {
      root.style.removeProperty("--notice-pop-h");
      return;
    }
    const set = () => root.style.setProperty("--notice-pop-h", `${pop.offsetHeight}px`);
    set();
    const watch = typeof ResizeObserver === "function" ? new ResizeObserver(set) : null;
    watch?.observe(pop);
    return () => watch?.disconnect();
  }, [pop, yields]);
  useEffect(() => () => void document.documentElement.style.removeProperty("--notice-pop-h"), []);
  return setPop;
}

/** The popup and the list: render once, above every page. Draws no popup while there is no notice. */
export function NoticeCorner() {
  const entries = useNotices();
  const open = useListOpen();
  const visible = usePageVisible();
  const [view, setView] = useState(START);
  if (view.from !== entries || view.open !== open) setView(follow(view, entries, open));
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const onHold = useCallback((key: string, on: boolean) => {
    setHeld((cur) => {
      if (cur.has(key) === on) return cur;
      const next = new Set(cur);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  useEffect(() => resetNoticeBoard, []);
  const stand = useYield(entries.length > 0);
  const measure = usePopupHeight(stand.yields);

  const pool = entries.filter((e) => !view.shut.has(e.key) && !e.folded);
  const at = pool.findIndex((e) => e.key === view.key);
  // A stack that yields shows only a Critical card, the first of them, and no pager: the rest wait, counted by the area, and do not count down.
  const current = open ? undefined : stand.yields ? pool.find((e) => e.severity === "crit") : pool[at];
  // A notice that arrives while it is hidden is announced by name, once.
  if (view.live !== null && view.live !== current?.key && stand.yields) setView({ ...view, live: null, said: [...view.said, view.live] });
  const page = (to: number) => {
    const next = pool[to];
    if (next) setView({ ...view, key: next.key, index: to, live: null, said: [] });
  };
  // The X of a notice that still needs the person puts it out of the popup only. After that X, or any X or button that takes its card away (a dismissal, Acknowledge), the focus
  // goes to the next card's X, or to the area when none is left, and stays where it is when the pressed control is still there (Hide them).
  const refocus = useRef(false);
  const putAway = (key: string) => setView(follow({ ...view, shut: new Set([...view.shut, key]) }, entries, open));
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const on = document.activeElement;
    if (on && on !== document.body && on.isConnected) return;
    (document.querySelector<HTMLElement>(".podium .corner .cnote .x") ?? document.querySelector<HTMLElement>(".podium .cbell"))?.focus();
  });
  const said = entries.filter((e) => view.said.includes(e.key));
  const announce = (list: readonly Entry[]) =>
    list.map((e) => (
      <p key={e.key}>
        New notice. {SEVERITY_WORD[e.severity]}: {e.name}
      </p>
    ));

  return (
    <div className="podium notice-layer">
      {/* Always there, so a screen reader hears what is put in them. */}
      <div className="vh" aria-live="polite" data-testid="notice-announce">
        {announce(said.filter((e) => e.severity !== "crit"))}
      </div>
      <div className="vh" aria-live="assertive" data-testid="notice-announce-critical">
        {announce(said.filter((e) => e.severity === "crit"))}
      </div>
      {entries.map((e) => (folds(e) && !e.folded ? <Expiry key={e.key} entry={e} running={visible && !held.has(e.key) && (open || current?.key === e.key)} /> : null))}
      {current && (
        <div
          className={stand.under ? "corner under" : "corner"}
          role="region"
          aria-label="Notices"
          ref={measure}
          style={stand.bottom === null ? undefined : { bottom: stand.bottom }}
          onClickCapture={(e) => (refocus.current = (e.target as Element).closest(".x, .acts button") !== null)}
        >
          <NoticeCard key={current.key} n={current} live={view.live === current.key} onHold={onHold} onPutAway={() => putAway(current.key)} />
          {pool.length > 1 && !stand.yields && (
            <div className="cpager" role="group" aria-label="Page through notices" data-testid="notice-pager">
              {/* aria-disabled, not disabled: the button that was just pressed keeps the focus at either end. */}
              <button type="button" className="btn sm" aria-disabled={at === 0} onClick={() => page(at - 1)}>
                Back
              </button>
              <span className="cpos" aria-live="polite">
                {at + 1} of {pool.length}
              </span>
              <button type="button" className="btn sm" aria-disabled={at === pool.length - 1} onClick={() => page(at + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
      {open && <NoticeList entries={entries} onHold={onHold} />}
    </div>
  );
}

const FOCUSABLE = "button:not([disabled]), a[href]";

/** Every notice not yet dismissed, above any dialog, with the page behind it blurred. Focus stays inside and goes back to what opened it. */
function NoticeList({ entries, onHold }: { entries: readonly Entry[]; onHold: (key: string, held: boolean) => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  // The cards closed with their X while they still need the person: out of this opening of the list, back the next time it opens.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  const shown = entries.filter((e) => !shut.has(e.key));
  // A modal's focus goes to its X: when it opens, and whenever the focus would otherwise be lost or leave it.
  const closeBtn = useRef<HTMLButtonElement>(null);
  // Following a link in the list goes to another page, and the focus is that page's to place.
  const leaving = useRef(false);
  const top = useRef<() => boolean>(() => true);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const layer = pushLayer(1);
    top.current = layer.isTop;
    const release = holdBodyClass("notices-open");
    leaving.current = false;
    closeBtn.current?.focus();
    // While the list is on top the page behind gets no keys, so Esc neither leaves wall mode nor closes a dialog under it.
    const onKey = (e: KeyboardEvent) => {
      if (!layer.isTop()) return;
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        setListOpen(false);
        return;
      }
      if (e.key !== "Tab") return;
      const f = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
      const first = f[0]!;
      const last = f[f.length - 1]!;
      if (e.shiftKey && (document.activeElement === first || !f.includes(document.activeElement as HTMLElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !dialog.current?.contains(e.target)) closeBtn.current?.focus();
    };
    const onNav = () => {
      leaving.current = true;
      setListOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus);
    window.addEventListener("hashchange", onNav);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus);
      window.removeEventListener("hashchange", onNav);
      layer.pop();
      release();
      if (leaving.current) return;
      (opener?.isConnected && opener !== document.body ? opener : document.querySelector<HTMLElement>(".podium .cbell"))?.focus();
    };
  }, []);

  // A notice dismissed from the list takes its button with it: the focus stays in the list.
  useEffect(() => {
    if (top.current() && !dialog.current?.contains(document.activeElement)) closeBtn.current?.focus();
  });

  const onFollow = (e: MouseEvent) => {
    const link = (e.target as Element).closest("a");
    if (!link || link.getAttribute("target") === "_blank") return;
    leaving.current = true;
    setListOpen(false);
  };

  return createPortal(
    <div className="podium notice-layer">
      <div
        className="nlist-scrim"
        data-testid="notice-scrim"
        onMouseDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // Without this the press would move the focus to the page after the list has given it back.
          e.preventDefault();
          setListOpen(false);
        }}
      >
        <div className="nlist" id={LIST_ID} role="dialog" aria-modal="true" aria-labelledby={`${LIST_ID}-h`} ref={dialog}>
          <div className="nlist-h">
            <h2 id={`${LIST_ID}-h`}>Notifications</h2>
            <span>{shown.length ? `${shown.length}, most severe first` : ""}</span>
            <button type="button" className="x" ref={closeBtn} aria-label="Close notifications" onClick={() => setListOpen(false)}>
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          </div>
          <div className="nlist-b" onClick={onFollow}>
            <StatusLine />
            {shown.length ? shown.map((e) => <NoticeCard key={e.key} n={e} onHold={onHold} onPutAway={() => setShut((cur) => new Set([...cur, e.key]))} />) : <p className="nlist-empty">{entries.length ? "Every notice is closed for now. They are back the next time this list opens." : "No notices. New ones appear here and in the lower-right corner."}</p>}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
