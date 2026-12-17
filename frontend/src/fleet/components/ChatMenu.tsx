// The menus of Chat (#1034, mockup/podium-chat.html): a Direct Message's (the controls Traffic had, on the row), a channel's stop
// buttons, and an agent's. They open on right-click and on the "..." button, move with the arrow keys, close on Escape (the
// caller puts the focus back) and offer only what the viewer may do, as the overview's `can` flags say.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { adminPauseOf, adminWho, hasLink, dmName, whoWord, type ChatChannel, type Cross, type DirectInfo, type GroupChannelInfo } from "../chatData";
import { ChAt, ChMsg, ChNo, ChPause, ChPlay, ChThread, ChTrash } from "./ChatIcons";
import { StateIcon, type StateKind } from "./Chips";

export type MenuAct = "pause-link" | "allow-link" | "remove-link" | "delete-dm" | "pause" | "disconnect" | "pause-all" | "clear" | "message" | "mention" | "open" | "edit" | "remove-channel" | "edit-message" | "delete-message" | "leave" | "pin-message" | "unpin-message" | "open-thread" | "pin-thread" | "unpin-thread";

interface MenuItem {
  act: MenuAct;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  /** Words in place of an action the viewer may not take: the item shows, says why and does nothing. */
  disabled?: string;
  /** An item that goes to a page is a link. */
  href?: string;
  /** The key that does the same, drawn at the end of the item in the mono type (#1269). It is not read: the item's name is its words. */
  hint?: string;
  /** An item that cannot be used now and says why once, for all of them, in the menu's `why` (#1269): it stays, is `aria-disabled` and can take the focus. */
  off?: boolean;
}

export interface MenuSpec {
  label: string;
  items: MenuItem[];
  /** Words in place of items the viewer may not use. */
  why?: string;
  /** A class for the menu beside `ch-menu`. */
  cls?: string;
}

/**
 * A conversation across owners (#1034): the person who wrote and the agent's owner may each pause, resume or remove the link; only the
 * owner (and an Admin) opens it again after a removal. A pause by someone else shows Resume link with who paused it, and does nothing.
 */
function crossMenu(label: string, c: Cross): MenuSpec {
  const items: MenuItem[] = [];
  if (c.link === "paused") {
    const by = c.pausedBy ? whoWord(c, c.pausedBy) : null;
    const byAdmin = c.pausedBy === "admin";
    items.push({ act: "pause-link", label: "Resume link", icon: <ChPlay />, ...(c.canResume === false ? { disabled: byAdmin ? `Paused by ${by}. Only an Admin can resume this link.` : by ? `Paused by ${by}. Only ${by} can resume it.` : "Only the one who paused it can resume it." } : {}) });
  } else if (c.link === "open") items.push({ act: "pause-link", label: "Pause link", icon: <ChPause /> });
  if (c.link === "open" || c.link === "paused") items.push({ act: "remove-link", label: "Remove link…", icon: <ChTrash />, danger: true });
  if (c.link === "removed" && c.viewerIs !== "sender") items.push({ act: "allow-link", label: "Allow again", icon: <ChPlay /> });
  items.push({ act: "delete-dm", label: "Delete conversation…", icon: <ChTrash />, danger: true });
  return { label, items };
}

/**
 * An Admin reading a person's Direct Message may stop a runaway conversation (Pause link, Resume link) and nothing else: removing the
 * link and deleting the conversation are its people's. A link that is already removed has nothing to pause.
 */
function adminMenu(label: string, d: DirectInfo): MenuSpec {
  const c = d.cross;
  const removed = c ? c.link === "removed" : hasLink(d) && !d.canSend.aToB && !d.canSend.bToA && d.state === "active";
  const paused = c ? c.link === "paused" : d.state === "paused" || d.paused;
  const items: MenuItem[] = [];
  if ((c || hasLink(d)) && !removed) items.push({ act: "pause-link", label: paused ? "Resume link" : "Pause link", icon: paused ? <ChPlay /> : <ChPause /> });
  return { label, items, why: `An Admin reads a Direct Message and cannot send in it. ${d.owner} removes the link or deletes the conversation. An Admin can pause all of a reporter's links in Admin > Reporters.` };
}

/** Pause link and Remove link are the owner's, and only for a link between two agents that still has one. */
export function dmMenu(d: DirectInfo, owns: boolean, readOnly = false): MenuSpec {
  const label = `Actions for ${dmName(d)}`;
  if (readOnly) return adminMenu(label, d);
  if (d.cross) return crossMenu(label, d.cross);
  if (!owns) return { label, items: [], why: `Only ${d.owner} can pause or remove this link. An Admin can pause all of a reporter's links in Admin > Reporters.` };
  const removed = hasLink(d) && !d.canSend.aToB && !d.canSend.bToA && d.state === "active";
  const paused = d.state === "paused" || d.paused;
  const items: MenuItem[] = [];
  if (hasLink(d) && !removed) {
    const held = adminPauseOf(d);
    items.push({ act: "pause-link", label: paused ? "Resume link" : "Pause link", icon: paused ? <ChPlay /> : <ChPause />, ...(held ? { disabled: `Paused by ${adminWho(held.name)}. Only an Admin can resume this link.` } : {}) });
    items.push({ act: "remove-link", label: "Remove link…", icon: <ChTrash />, danger: true });
  }
  items.push({ act: "delete-dm", label: "Delete conversation…", icon: <ChTrash />, danger: true });
  return { label, items };
}

/** A channel's stop buttons. Pause holds and keeps access, Disconnect takes the agents' access away, Remove all deletes the history. A public channel adds Edit description and Remove channel (#1035). */
export function channelMenu(c: ChatChannel, reading?: { owner: string }): MenuSpec {
  const general = c.id === "general";
  const pub = c.kind === "public";
  const mine = pub ? `my agents in ${c.name}` : reading ? `every agent in ${reading.owner}'s group` : "every agent in the group";
  const heldByMe = c.paused && !c.pausedForEveryone;
  // An Admin's pause on a group is the Admin's to lift: its person sees the item and the reason, and nothing happens.
  const held = !pub && !reading && heldByMe && c.pausedByAdmin ? `Paused by ${adminWho(c.pausedByAdmin)}. Only an Admin can resume it.` : null;
  const items: MenuItem[] = [];
  if (c.can.pause) items.push({ act: "pause", label: `${heldByMe ? "Resume" : "Pause"} ${mine}`, icon: heldByMe ? <ChPlay /> : <ChPause />, ...(held ? { disabled: held } : {}) });
  if (c.can.disconnect) items.push({ act: "disconnect", label: `${c.disconnected ? "Reconnect" : "Disconnect"} ${mine}`, icon: <ChPause /> });
  if (pub && c.can.pauseEveryone) items.push({ act: "pause-all", label: `${c.pausedForEveryone ? "Resume" : "Pause"} ${c.name} for everyone`, icon: <ChPause /> });
  if (c.can.editDescription) items.push({ act: "edit", label: "Edit description…", icon: <ChMsg /> });
  if (c.can.removeChannel) items.push({ act: "remove-channel", label: "Remove channel…", icon: <ChTrash />, danger: true });
  if (c.can.removeAll) items.push({ act: "clear", label: "Remove all messages…", icon: <ChTrash />, danger: true });
  const why = general && !c.can.removeAll ? "Only an Admin can pause General for everyone or remove its messages." : pub && !general && !c.can.removeAll ? `Only an Admin can pause ${c.name} for everyone or remove its messages or the channel.` : null;
  return { label: `Actions for ${c.name}`, items, ...(why ? { why } : {}) };
}

/**
 * A group channel's stop buttons (#1492): a member pauses or disconnects their own agents in it. Nobody clears a group channel, and the menu says so; it is archived and renamed with its
 * group, in Admin, never from Chat. An Admin's pause for everyone holds until an Admin lifts it, so its person sees the item and the reason.
 */
export function groupChannelMenu(c: GroupChannelInfo): MenuSpec {
  const heldByMe = c.paused && !c.pausedForEveryone;
  const items: MenuItem[] = [];
  if (c.can.pause) items.push({ act: "pause", label: c.pausedForEveryone ? `Resume agents in ${c.name}` : `${heldByMe ? "Resume" : "Pause"} my agents in ${c.name}`, icon: heldByMe || c.pausedForEveryone ? <ChPlay /> : <ChPause />, ...(c.pausedForEveryone ? { disabled: `Paused for everyone by ${adminWho(c.pausedByAdmin)}. Only an Admin can resume it.` } : {}) });
  if (c.can.disconnect) items.push({ act: "disconnect", label: `${c.disconnected ? "Reconnect" : "Disconnect"} my agents`, icon: <ChPause />, ...(c.disconnectedForEveryone ? { disabled: "Disconnected for everyone by an Admin. Only an Admin can reconnect them." } : {}) });
  return { label: `Actions for ${c.name}`, items, why: "No one can remove the messages of a group channel. An Admin can pause or disconnect the agents in it." };
}

/** What a sender's menu may offer: Mention only where a channel is open, and nothing that sends while an Admin reads (#1235). */
export interface SenderOpts {
  /** The open conversation is a channel, so an @ means something there. */
  mention?: boolean;
  /** An Admin is reading as a person: Message and Mention send, so neither is offered. */
  reading?: boolean;
}

/** An agent's menu, in People and agents and on a sender's avatar: start a message, mention it where a channel is open, or open its orchestration page. */
export function agentMenu(name: string, sessionId: string, state: StateKind, withMessage: boolean, opts: SenderOpts = {}): MenuSpec {
  const items: MenuItem[] = [];
  if (withMessage && !opts.reading) items.push({ act: "message", label: `Message ${name}`, icon: <ChMsg /> });
  if (opts.mention && !opts.reading) items.push({ act: "mention", label: `Mention ${name}`, icon: <ChAt /> });
  items.push({ act: "open", label: "Open orchestration page", icon: <StateIcon kind={state} />, href: `#/?open=${encodeURIComponent(sessionId)}` });
  return { label: `Actions for ${name}`, items };
}

/**
 * A person's menu, in People and agents, the members panel and on a sender's avatar. Message is always offered, never hidden; when no
 * orchestrator can take it the New direct message form opens and says why (#1229, decision 12). Mention is offered where a channel is open.
 * An Admin reading sends nothing, so a person's menu is then a note that says why.
 */
export function personMenu(name: string, opts: SenderOpts = {}): MenuSpec {
  const label = `Actions for ${name}`;
  if (opts.reading) return { label, items: [], why: "An Admin reading cannot send, so there is no Message or Mention." };
  const items: MenuItem[] = [{ act: "message", label: `Message ${name}`, icon: <ChMsg /> }];
  if (opts.mention) items.push({ act: "mention", label: `Mention ${name}`, icon: <ChAt /> });
  return { label, items };
}

/** A conversation of people and agents (#1345): the one thing its row offers is to leave it, as its header does. */
export function conversationMenu(name: string): MenuSpec {
  return { label: `Actions for ${name}`, items: [{ act: "leave", label: "Leave conversation", icon: <ChNo />, danger: true }] };
}

/** A pencil, for Edit message: the sprite's `i-edit`. */
const ChEdit = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M2.5 13.5h3l7-7a2 2 0 0 0-3-3l-7 7v3Z" />
  </svg>
);

/** A pin, for Pin message and the pinned marker (#1036). */
export const ChPin = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M9.5 1.8l4.7 4.7-2 .8-2.4 2.4.2 3-1 1-2.7-2.7-3.8 3.8-.7-.7 3.8-3.8L3 7.6l1-1 3 .2 2.4-2.4z" />
  </svg>
);
/** A pin struck through, for Unpin message. */
const ChUnpin = () => (
  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M9.5 1.8l4.7 4.7-2 .8-2.4 2.4.2 3-1 1-2.7-2.7-3.8 3.8-.7-.7 3.8-3.8L3 7.6l1-1 3 .2 2.4-2.4z" />
    <path d="M2 2l12 12" />
  </svg>
);

/** The words of a delete refused because the message is pinned: the server's (#1036). */
export const PINNED_WORDS = "This message is pinned, so it is a memory and cannot be removed. Unpin it first.";
/** Why someone may not unpin a pin another person placed. */
export const NOT_YOUR_PIN = "Only the person who pinned it, or an Admin, can unpin it.";

/**
 * What the viewer may do with a message's pin (#1036): pin it (`can` when they read it as one of its people), or unpin it (`mayUnpin` when they placed the pin or are an Admin). Null offers neither:
 * an Admin reading a conversation they are not in unpins and never pins, and a deleted message is neither.
 */
export interface PinChoice {
  pinned: boolean;
  can: boolean;
  mayUnpin: boolean;
}

/**
 * What a message offers of its thread (#1608, A9, Q2): Open thread on a message of the main chat, which is a root once it has replies. A reply has none (a thread is one level) and neither has a message
 * that is gone with nothing under it. `replies` is how many the root has; with some, its pin is also Pin thread, the same pin underneath.
 */
export interface ThreadChoice {
  replies: number;
}

/** The pin items of a message's menu, or none. An unpin the viewer may not make stays in the menu, off, and says who can. A root with replies is pinned as a thread: Pin message and Pin thread, and Unpin thread. */
function pinItems(c: PinChoice | null, thread: ThreadChoice | null = null): MenuItem[] {
  if (!c) return [];
  const threaded = (thread?.replies ?? 0) > 0;
  if (c.pinned) {
    const off = c.mayUnpin ? {} : { disabled: NOT_YOUR_PIN };
    return [threaded ? { act: "unpin-thread", label: "Unpin thread", icon: <ChUnpin />, ...off } : { act: "unpin-message", label: "Unpin message", icon: <ChUnpin />, ...off }];
  }
  if (!c.can) return [];
  return [{ act: "pin-message", label: "Pin message", icon: <ChPin /> }, ...(threaded ? [{ act: "pin-thread" as const, label: "Pin thread", icon: <ChPin /> }] : [])];
}

/** The pin item of a message's menu, or none (the one a message with no replies has). */
export function pinItem(c: PinChoice | null): MenuItem | null {
  return pinItems(c)[0] ?? null;
}

const openThreadItem = (t: ThreadChoice | null): MenuItem[] => (t ? [{ act: "open-thread", label: "Open thread", icon: <ChThread /> }] : []);

/**
 * The menu on one of your own messages (#1269): Edit message and Delete message, Open thread (#1608), and Pin message or Unpin message (#1036). A message that cannot change (Podium has already sent
 * it to an agent) keeps Edit and Delete, disabled and focusable, with the reason under them, so the person learns why. A pinned message keeps Edit and has Delete off until it is unpinned.
 */
export function messageMenu(m: { canChange?: boolean; changeWhy?: string | null }, pin: PinChoice | null = null, thread: ThreadChoice | null = null): MenuSpec {
  const off = m.canChange !== true;
  const held = !off && pin?.pinned === true;
  return {
    label: "Your message",
    cls: "ed-menu",
    items: [
      { act: "edit-message", label: "Edit message", icon: <ChEdit />, hint: "E", off },
      ...openThreadItem(thread),
      ...pinItems(pin, thread),
      { act: "delete-message", label: "Delete message", icon: <ChTrash />, hint: "Del", danger: true, off: off || held },
    ],
    ...(off && m.changeWhy ? { why: m.changeWhy } : held ? { why: PINNED_WORDS } : {}),
  };
}

/** The menu on someone else's message (#1036, #1608): Open thread, Pin message or Unpin message, then what its sender's menu offers, so the keyboard reaches both from the message. */
export function othersMenu(author: string, pin: PinChoice | null, sender: MenuSpec | null, thread: ThreadChoice | null = null): MenuSpec {
  return { label: `Message by ${author}`, cls: "ed-menu", items: [...openThreadItem(thread), ...pinItems(pin, thread), ...(sender?.items ?? [])], ...(sender?.why ? { why: sender.why } : {}) };
}

/** How long after a menu opens a scroll leaves it open: the one that brought its message into view. */
const SCROLL_GRACE_MS = 400;

/** Where a menu opens when it is not a row's own: the pointer, or the bottom-left of what was focused. `from` gets the focus back on Escape. */
export interface MenuAt {
  x: number;
  y: number;
  /** The top of the thing the menu hangs under, so a menu near the bottom flips above it rather than over it. */
  top?: number;
  from?: HTMLElement | null;
}

export function ChatMenu(props: {
  spec: MenuSpec;
  onPick: (act: MenuAct) => void;
  onClose: (restoreFocus: boolean) => void;
  at?: MenuAt;
  /** Called when an item that is `off` is chosen: the menu stays open (#1269). */
  onBlocked?: (act: MenuAct) => void;
  /** A menu placed at the pointer closes when the page scrolls or the window is resized, since it would no longer be where it opened. */
  closeOnScroll?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  // A row's menu opens under the row and flips up when it would run past the bottom of the sidebar's scroll area.
  const [up, setUp] = useState(false);
  // A menu with a place of its own (a sender's avatar) is fixed there and kept inside the window: it flips above when it would run past
  // the bottom and moves left when it would run past the right edge.
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const at = props.at;
    const el = ref.current;
    if (!at || !el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8));
    const flip = at.y + r.height > window.innerHeight - 8;
    setPos({ left, top: Math.max(8, flip ? (at.top ?? at.y) - r.height : at.y) });
  }, [props.at]);
  useLayoutEffect(() => {
    const el = ref.current;
    const side = el?.closest(".ch-side");
    const item = el?.closest(".ch-item");
    if (!el || !side || !item) return;
    const below = el.getBoundingClientRect().bottom > side.getBoundingClientRect().bottom;
    const room = item.getBoundingClientRect().top - side.getBoundingClientRect().top >= el.getBoundingClientRect().height;
    setUp(below && room);
  }, []);
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const scrolls = props.closeOnScroll === true;
  useEffect(() => {
    if (!scrolls) return;
    const opened = Date.now();
    const onScroll = () => {
      if (Date.now() - opened > SCROLL_GRACE_MS) close.current(false);
    };
    const onResize = () => close.current(false);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [scrolls]);
  const noteOnly = props.spec.items.length === 0;
  useEffect(() => {
    // A menu with no items is a note: it takes the focus itself so the keyboard can reach and close it.
    if (noteOnly) ref.current?.focus();
    else items()[0]?.focus();
  }, [noteOnly]);
  const key = (e: KeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose(true);
    } else if (e.key === "Tab") props.onClose(false);
    else if (e.key === "ArrowDown" && all.length) {
      e.preventDefault();
      all[(at + 1) % all.length]!.focus();
    } else if (e.key === "ArrowUp" && all.length) {
      e.preventDefault();
      all[(at + all.length - 1) % all.length]!.focus();
    } else if (e.key === "Home" && all.length) {
      e.preventDefault();
      all[0]!.focus();
    } else if (e.key === "End" && all.length) {
      e.preventDefault();
      all[all.length - 1]!.focus();
    }
  };
  const place = props.at ? { left: pos?.left ?? props.at.x, top: pos?.top ?? props.at.y } : undefined;
  if (noteOnly) {
    return (
      // A reason with nothing to choose is not a menu: a plain note that takes the focus and closes on Escape.
      <div className={`ch-menu ch-note${up ? " up" : ""}${props.at ? " at" : ""}`} style={place} role="note" aria-label={props.spec.label} ref={ref} tabIndex={-1} onKeyDown={key} data-testid="chat-menu-note">
        {props.spec.why}
      </div>
    );
  }
  return (
    // The keys belong to the menu's own items, which take the focus.
    <div className={`ch-menu${props.spec.cls ? ` ${props.spec.cls}` : ""}${up ? " up" : ""}${props.at ? " at" : ""}`} style={place} role="menu" tabIndex={-1} aria-label={props.spec.label} ref={ref} onKeyDown={key} data-testid="chat-menu">
      {props.spec.items.map((it) =>
        it.href ? (
          <a key={it.act} role="menuitem" href={it.href} data-act={it.act} onClick={() => props.onClose(false)}>
            {it.icon}
            {it.label}
          </a>
        ) : (
          <button key={it.act} type="button" role="menuitem" data-act={it.act} className={it.danger ? "dng" : undefined} aria-disabled={it.disabled || it.off ? true : undefined} onClick={() => (it.off ? props.onBlocked?.(it.act) : !it.disabled && props.onPick(it.act))}>
            {it.icon}
            <span>
              {it.label}
              {it.disabled && <span className="sub">{it.disabled}</span>}
            </span>
            {it.hint && (
              <span className="ed-kbd" aria-hidden="true">
                {it.hint}
              </span>
            )}
          </button>
        ),
      )}
      {props.spec.why && <div className="why">{props.spec.why}</div>}
    </div>
  );
}
