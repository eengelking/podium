// What a conversation of people and a group channel share (#1278, #1492): a thread of one's own editable messages with a menu, a confirmation before a delete, and a body that stays at the
// newest message. The two threads read and write through different routes, so each passes its own read of the old text, its own save and its own patch; the state, the focus and the
// scroll refs, the menu's click-away and the row actions are one copy here.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { RespondError } from "../respondApi";
import { failReason } from "../useMyPeers";
import { plain, type ChatApi } from "../chatData";
import type { MenuAt } from "./ChatMenu";

/** What a failed call says: the server's own words for a refusal, otherwise what could not be done and what stays. */
export const fail = (e: unknown, what: string, stays: string): string => (e instanceof RespondError && e.status < 500 ? e.message : `Could not ${what}: ${plain(failReason(e))}. ${stays} Try again.`);

export interface ThreadEditOpts<M> {
  /** The text of a message as it was, to tell an unchanged save from a change. */
  wasText: (id: string) => string;
  /** Saves the new text and answers the changed message. */
  edit: (id: string, text: string) => Promise<M>;
  patch: (m: M) => void;
  /** Deletes the message and answers what is left of it. */
  remove: (id: string) => Promise<M>;
}

type Pending = { id: string; error: string | null; busy: boolean } | null;

/** The edit, delete and menu state of a thread, with the refs that keep the newest message in view. */
export function useThreadEditing<M>(o: ThreadEditOpts<M>) {
  const [editing, setEditing] = useState<Pending>(null);
  const [deleting, setDeleting] = useState<Pending>(null);
  const [menu, setMenu] = useState<{ key: string; at: MenuAt } | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const near = useRef(true);
  const grew = useRef<number | null>(null);
  const lastNewest = useRef<string | null>(null);
  const lastOldest = useRef<string | null>(null);
  const refocus = (id: string) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));

  const save = async (id: string, text: string) => {
    if (text.trim() === o.wasText(id).trim()) {
      setEditing(null);
      return refocus(id);
    }
    setEditing({ id, error: null, busy: true });
    try {
      o.patch(await o.edit(id, text.trim()));
      setEditing(null);
      refocus(id);
    } catch (e) {
      setEditing({ id, error: fail(e, "save", "Your message is unchanged."), busy: false });
    }
  };
  const doDelete = async () => {
    if (!deleting) return;
    const { id } = deleting;
    setDeleting({ id, error: null, busy: true });
    try {
      o.patch(await o.remove(id));
      setDeleting(null);
      refocus(id);
    } catch (e) {
      setDeleting({ id, error: fail(e, "delete", "Your message is still there."), busy: false });
    }
  };
  const live = useRef(save);
  useLayoutEffect(() => {
    live.current = save;
  });
  const startEdit = (id: string) => {
    setMenu(null);
    setDeleting(null);
    setEditing({ id, error: null, busy: false });
  };
  const askDelete = (id: string) => {
    setMenu(null);
    setEditing(null);
    setDeleting({ id, error: null, busy: false });
  };
  const closeMenu = (restore: boolean) => {
    const from = menu?.at.from;
    setMenu(null);
    if (restore && from) setTimeout(() => from.focus(), 0);
  };
  // A click away from an open menu closes it.
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.(".ch-menu")) setMenu(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [menu]);

  return { editing, setEditing, deleting, setDeleting, menu, setMenu, focus, refocus, section, body, near, grew, lastNewest, lastOldest, live, doDelete, startEdit, askDelete, closeMenu };
}

/**
 * What a thread does once it has read: goes back to the list when the viewer no longer has it, tells the server how far they have read when someone who may is looking, and keeps the
 * newest row in view when something new arrives, unless the person has scrolled up (earlier rows that come in above keep the place being read).
 */
export function useThreadSettled(
  ed: Pick<ReturnType<typeof useThreadEditing>, "body" | "near" | "grew" | "lastNewest" | "lastOldest">,
  o: { api: ChatApi; thread: string; marks: boolean; loaded: boolean; status: number | null | undefined; onGone: () => void; newest: string | null; oldest: string | null; newestRow: string | null; unread: number },
) {
  useEffect(() => {
    if (o.loaded && o.status === 404) o.onGone();
  }, [o.loaded, o.status, o.onGone]);
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!o.marks || !o.loaded || !o.newest || o.unread === 0) return;
    const mark = `${o.newest}|${o.unread}`;
    if (marked.current === mark) return;
    marked.current = mark;
    void o.api.markRead(o.thread, o.newest).catch(() => {});
  }, [o.api, o.thread, o.marks, o.loaded, o.newest, o.unread]);
  useLayoutEffect(() => {
    const el = ed.body.current;
    if (!el) return;
    if (ed.grew.current !== null && o.oldest !== ed.lastOldest.current) el.scrollTop += el.scrollHeight - ed.grew.current;
    else if (o.newestRow !== ed.lastNewest.current && ed.near.current) el.scrollTop = el.scrollHeight;
    ed.grew.current = null;
    ed.lastNewest.current = o.newestRow;
    ed.lastOldest.current = o.oldest;
  });
}

/** The row actions, built once: the keyboard and menu ones come from the thread's own navigation, which never changes. */
export function useRowActs<A extends { onContext: unknown; onSender: unknown }>(ed: Pick<ReturnType<typeof useThreadEditing>, "live" | "setEditing" | "refocus">, nav: { acts: A }) {
  return useMemo(
    () => ({
      onSave: (id: string, text: string) => void ed.live.current(id, text),
      onCancel: (id: string) => {
        ed.setEditing(null);
        ed.refocus(id);
      },
      onContext: nav.acts.onContext as A["onContext"],
      onSender: nav.acts.onSender as A["onSender"],
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nav.acts never changes
    [],
  );
}

/** How far from the newest message the reader may be and still count as at it. */
const NEAR_PX = 48;
/** How far up the reader has to be before Newest messages shows, so a small scroll does not raise it. */
const AWAY_PX = 160;

/** Whether the reader has scrolled away from the newest message, kept as the list scrolls, for the Newest messages button (#1036, Q12). */
export function useAway() {
  const [away, setAway] = useState(false);
  const onScroll = (el: HTMLElement) => {
    const off = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAway((was) => (was ? off >= NEAR_PX : off > AWAY_PX));
  };
  return { away, onScroll };
}

/**
 * Newest messages (#1036, Q12, Q15): over the bottom edge of the list while the reader is scrolled up, above the message box. It takes them to the newest message and goes. It is the last
 * thing in the scroller and sticks to its bottom edge, so it never scrolls away.
 */
export function NewestButton(p: { away: boolean; bodyRef: RefObject<HTMLDivElement | null>; /** What it says: "Newest messages" in a chat, "Newest replies" in a thread (#1608, Q12, Q15). */ label?: string }) {
  if (!p.away) return null;
  return (
    <button
      type="button"
      className="btn sm pn-jump"
      data-testid="chat-newest"
      onClick={() => {
        const el = p.bodyRef.current;
        if (el) el.scrollTop = el.scrollHeight;
      }}
    >
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <path d="M3.5 6l4.5 4.5L12.5 6" />
      </svg>
      <span>{p.label ?? "Newest messages"}</span>
    </button>
  );
}

/** The scrolling body of a thread: a focusable region that says whether the reader is near the newest message, the box for a failed read, and Newest messages when scrolled up. */
export function ThreadBody(p: { bodyRef: RefObject<HTMLDivElement | null>; near: MutableRefObject<boolean>; error: { status: number | null; text: string } | null; loaded: boolean; children: ReactNode; /** A thread's replies (#1608): their own region, name and button. */ replies?: boolean }) {
  const away = useAway();
  return (
    <div
      className={p.replies ? "ch-body pn-rep" : "ch-body"}
      ref={p.bodyRef}
      role="region"
      tabIndex={0} /* NOSONAR S6845: a focusable scroll region, by design (the same as the thread of a channel) */
      aria-label={p.replies ? "Replies, oldest first" : "Messages, oldest first"}
      onScroll={(e) => {
        const el = e.currentTarget;
        p.near.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
        away.onScroll(el);
      }}
    >
      {p.error && p.error.status !== 404 && <div className="errbox" role="alert">Could not load the {p.replies ? "replies" : "messages"}: {p.error.text}. It reads again when something changes.</div>}
      {p.loaded ? p.children : <div className="hint">Loading…</div>}
      <NewestButton away={away.away} bodyRef={p.bodyRef} {...(p.replies ? { label: "Newest replies" } : {})} />
    </div>
  );
}
