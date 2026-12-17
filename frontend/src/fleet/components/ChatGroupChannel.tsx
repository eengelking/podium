// A group channel's thread (#1492, DECISIONS 88, mockup/podium-group-channels.html): the private channel of an Admin group of two or more people. It shows who is in it (the people of
// the group and the agents their owners joined), its messages and, merged among them by time, the lines that say who was added or removed and when it was archived or unarchived.
// Only a current member reads or writes it; the page lists no channel that is archived or that the viewer left. It reads again whenever the console's content-free `chat` signal
// moves, as every thread of Chat does. A message is drawn by the same row as a channel's, and its text is only ever drawn as text. An Admin's read is #1490, not this file.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Landing } from "../landing";
import { RespondError } from "../respondApi";
import { authorKey, channelDelivery, continuesRun, isReply, dayLabel, groupChannelAddresses, groupChannelLineWords, groupChannelRecordLine, groupChannelSub, liveReaders, onDay, sameDay, type AdminRead, type Address, type ChannelMessage, type ChatApi, type ChatOverview, type GroupChannelInfo, type GroupChannelLine } from "../chatData";
import { useGroupChannel, type GroupChannelRow, type ThreadMessage } from "../useChat";
import type { SessionView } from "../types";
import { ChatAvatar } from "./ChatAvatar";
import { ChatComposer } from "./ChatComposer";
import { ChatIntro } from "./ChatIntro";
import { ChatMembersStack, ChatMembersView, STATE_WORD, type Member } from "./ChatMembers";
import { ChatMenu, PINNED_WORDS, messageMenu, othersMenu, type MenuAct, type ThreadChoice } from "./ChatMenu";
import { ChatReplies } from "./ChatReplies";
import { ChatPinStrip, ChatPinnedView, PinTag, usePins, type PinPlace } from "./ChatPins";
import { ChatSidePanel, type SideTab } from "./ChatSidePanel";
import { agentState } from "./ChatSidebar";
import { ChEye, ChLock, ChPause, ChNo } from "./ChatIcons";
import { AdminReadBanners, MemberReadBanner } from "./GroupChannelReads";
import { DeleteMessageDialog, Message, agentRefOf, bodyOf, hasMenu, mineOf, noPeriod, replyOf, tombstone, whyNot } from "./ChatThread";
import { useOwnMessageNav } from "./useOwnMessageNav";
import { ThreadBody, fail, useRowActs, useThreadEditing, useThreadSettled } from "./useThreadEditing";
import { hm } from "../trafficData";
import { useReadPingMs } from "../readPing";

/** The shapes inside a line's circle (the mockup's): a plus, a minus, a slash for a revoked person, a turn back for a restored one, an arrow for a rename. */
const GLYPH: Record<GroupChannelLine["action"], { kind: string; d: string }> = {
  added: { kind: "add", d: "M8 5.2v5.6M5.2 8h5.6" },
  unarchived: { kind: "add", d: "M8 5.2v5.6M5.2 8h5.6" },
  removed: { kind: "remove", d: "M5.2 8h5.6" },
  archived: { kind: "remove", d: "M5.2 8h5.6" },
  revoked: { kind: "revoke", d: "M3.8 3.8l8.4 8.4" },
  restored: { kind: "restore", d: "M5.4 7.6h4.2a1.8 1.8 0 010 3.6H8M5.4 7.6L7 6M5.4 7.6L7 9.2" },
  renamed: { kind: "rename", d: "M5 8h6M9 6l2 2-2 2" },
};

/** A line's small shape. The words carry the meaning, so the shape is decoration. */
function LineGlyph({ action }: { action: GroupChannelLine["action"] }) {
  const g = GLYPH[action];
  return (
    <svg className="gc-kind" data-kind={g.kind} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6" />
      <path d={g.d} />
    </svg>
  );
}

/** One message as the shared row has it. The same object for the same message, so a row that did not change is not drawn again (#1311). */
const wrapped = new WeakMap<ChannelMessage, ThreadMessage>();
const asThread = (m: ChannelMessage): ThreadMessage => {
  let t = wrapped.get(m);
  if (!t) {
    t = { id: m.id, at: m.createdAt, channel: m, direct: null };
    wrapped.set(m, t);
  }
  return t;
};

/** The members the shared panel lists: the people of the group (the viewer marked) and each agent joined to the channel, with its person. */
function channelMembers(c: GroupChannelInfo, sessions: Record<string, SessionView>): Member[] {
  const people = c.people.map((p, i): Member => ({ key: `p:${i}:${p.name}`, kind: p.you ? "you" : "person", name: p.name, line: `In the group ${c.name}`, state: null, word: null }));
  // An agent whose person is out of the group has no access, so it is not a member now.
  const agents = c.agents.filter((a) => a.active).map((a): Member => {
    const state = agentState(sessions, a.sessionId, null, a.live);
    return { key: `a:${a.sessionId}`, kind: "agent", name: a.name, line: `Joined by ${a.mine ? "you" : (a.owner ?? "a member")}`, state, word: STATE_WORD[state], ...(sessions[a.sessionId] ? { family: sessions[a.sessionId]!.modelFamily } : {}) };
  });
  return [...people, ...agents];
}


/** One of the viewer's own agents in the join list: running, or already in the channel. */
interface OwnAgent {
  sessionId: string;
  name: string;
  state: ReturnType<typeof agentState>;
  inside: boolean;
}

/**
 * "Add my agents" (mockup/podium-group-channels.html): the button in the members panel opens the viewer's own running agents, each with Add or Remove. An agent is joined by its person
 * only; the server refuses another person's. The channel reads again for the `chat` signal, so a change shows here and on every other console without a reload.
 */
function OwnAgents(p: { api: ChatApi; channel: GroupChannelInfo; overview: ChatOverview; sessions: Record<string, SessionView>; onChanged: () => Promise<void>; onSaid: (words: string) => void }) {
  const c = p.channel;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const inside = new Set(c.agents.filter((a) => a.active && a.mine).map((a) => a.sessionId));
  const mine = new Map<string, OwnAgent>();
  for (const a of c.agents) if (a.active && a.mine) mine.set(a.sessionId, { sessionId: a.sessionId, name: a.name, state: agentState(p.sessions, a.sessionId, null, a.live), inside: true });
  for (const a of p.overview.agents) if (a.status !== "done" && !mine.has(a.sessionId)) mine.set(a.sessionId, { sessionId: a.sessionId, name: a.name, state: agentState(p.sessions, a.sessionId, a.status), inside: false });
  const rows = [...mine.values()];
  const change = async (a: OwnAgent) => {
    setBusy(a.sessionId);
    setErr(null);
    try {
      if (inside.has(a.sessionId)) await p.api.removeGroupChannelAgent(c.groupId, a.sessionId);
      else await p.api.addGroupChannelAgent(c.groupId, a.sessionId);
      p.onSaid(inside.has(a.sessionId) ? `Took ${a.name} out of ${c.name}.` : `Added ${a.name} to ${c.name}.`);
      await p.onChanged();
    } catch (e) {
      setErr(fail(e, inside.has(a.sessionId) ? "take the agent out" : "add the agent", "Nothing changed."));
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <button type="button" className="btn sm" aria-expanded={open} aria-controls="gc-own-agents" data-testid="chat-group-add-agents" onClick={() => setOpen(!open)}>
        Add my agents
      </button>
      {open && (
        <div id="gc-own-agents" className="gc-own" data-testid="chat-group-own-agents">
          {err && (
            <p className="hint" role="alert">
              {err}
            </p>
          )}
          {rows.length === 0 ? (
            <p className="hint">None of your agents is running.</p>
          ) : (
            <ul>
              {rows.map((a) => (
                <li key={a.sessionId}>
                  <ChatAvatar kind="agent" name={a.name} state={a.state} {...(p.sessions[a.sessionId] ? { family: p.sessions[a.sessionId]!.modelFamily } : {})} size={22} />
                  <span className="gc-own-n">
                    <bdi>{a.name}</bdi>
                  </span>
                  <button type="button" className="btn sm" disabled={busy !== null} aria-label={`${inside.has(a.sessionId) ? "Take" : "Add"} ${a.name} ${inside.has(a.sessionId) ? "out of" : "to"} ${c.name}`} onClick={() => void change(a)}>
                    {inside.has(a.sessionId) ? "Remove" : "Add"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

/** A row of the open channel: a message or a membership line, or the record of an Admin's read among them. */
type Entry = GroupChannelRow | { kind: "read"; id: string; at: number; read: AdminRead };

export interface GroupChannelProps {
  api: ChatApi;
  /** The channel as the list has it. */
  channel: GroupChannelInfo;
  overview: ChatOverview;
  sessions: Record<string, SessionView>;
  rev: number;
  /** The Chat page's clock: the date, which is all a message prints of the time, so a read does not draw the rows again. */
  now: number;
  landing: Landing;
  members: boolean;
  onMembers: (open: boolean) => void;
  /** Which tab of the right panel shows (#1036). */
  tab: SideTab;
  onTab: (t: SideTab) => void;
  /** The thread that is open in the Thread tab (#1608): the id of its root message, or null. */
  root: string | null;
  /** Opens the thread of a message in the panel's Thread tab. */
  onOpenThread: (id: string) => void;
  onBack: () => void;
  /** The channel is no longer the viewer's (they left, or it was archived): the page goes back to the list. */
  onGone: () => void;
  /** The page's own confirmations and errors, above the messages, as every thread has them. */
  alert: ReactNode;
  draft: string;
  onDraft: (text: string) => void;
  /** The page reads again (the list's counts). */
  onChanged: () => Promise<void>;
  onSaid: (words: string) => void;
  /** The server's clock at the last read, for hiding an Admin's reading that has ended. */
  serverNow: number;
  /**
   * An Admin who is not a member reads it (#1490), after the warning: nothing can be sent, the members are told, and the open read pings so they keep seeing it. `members` is how many it tells; `onStop`
   * leaves the read. The channel is then a stand-in with no people or agents of its own.
   */
  asAdmin?: { members: number; onStop: () => void };
}

export function ChatGroupChannel(p: GroupChannelProps) {
  const c = p.channel;
  const o = p.overview;
  const reader = p.asAdmin;
  const t = useGroupChannel(p.api, c.groupId, p.rev, p.landing, !!reader);
  // An Admin's open read pings every 15 seconds, and while the tab is hidden it does not. A ping that fails shows nothing: the next one tries again. A ping the server answers 409
  // says the read is not open any more (it ran out, or the Admin's place in the channel changed), so the page goes back to the warning and reads nothing until it is confirmed (#1490).
  const stop = reader?.onStop;
  const every = useReadPingMs();
  useEffect(() => {
    if (!reader || !t.loaded || t.error) return;
    const ping = () => {
      if (document.visibilityState === "hidden") return;
      p.api.readingGroupChannel(c.groupId).catch((err: unknown) => {
        if (err instanceof RespondError && err.status === 409) stop?.();
      });
    };
    const timer = setInterval(ping, every);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [p.api, c.groupId, reader, stop, t.loaded, t.error, every]);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ed = useThreadEditing<ChannelMessage>({ wasText: (id) => byId.get(id)?.channel?.text ?? "", edit: async (id, text) => (await p.api.editGroupChannelMessage(c.groupId, id, text)).message, patch: (m) => t.patch(m), remove: async (id) => (await p.api.deleteGroupChannelMessage(c.groupId, id)).message });
  const { editing, deleting, setDeleting, menu, setMenu, focus, refocus, section, body, near, grew, startEdit, askDelete, closeMenu, doDelete } = ed;

  const messages = useMemo(() => t.rows.flatMap((r) => (r.kind === "message" ? [asThread(r.message)] : [])), [t.rows]);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const names = c.people.map((x) => x.name);
  const namesKey = JSON.stringify(names);
  // The same array until a name changes, so a row is not drawn again for a new list.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `names` is read as its own text
  const people = useMemo(() => names, [namesKey]);


  // Pins (#1036), through the channel's own route. An Admin reading it from outside unpins (inside the read) and never pins.
  const place = useMemo<PinPlace>(() => ({ path: `/group-channels/${c.groupId}`, owner: null, label: c.name }), [c.groupId, c.name]);
  const me = { id: o.me.id, admin: o.me.admin };
  const pins = usePins(p.api, place, p.rev, me, !!reader, (s) => nav.setSaid(s));
  const choiceOf = (m: ThreadMessage) => pins.choice(bodyOf(m).pinned, !!bodyOf(m).deletedAt);
  // Open thread (#1608): on a message of the main chat, and on a deleted one only while replies stand under it.
  const threadChoice = (m: ThreadMessage): ThreadChoice | null => {
    const b = bodyOf(m);
    return isReply(b) || (b.deletedAt && !b.replyCount) ? null : { replies: b.replyCount ?? 0 };
  };

  const nav = useOwnMessageNav<ThreadMessage>({
    messages,
    isMine: (m) => mineOf(m, o.me),
    whyNot,
    whyNotDelete: (m) => (bodyOf(m).pinned ? PINNED_WORDS : ""),
    hasMenu: (m) => hasMenu(m, o.me) || choiceOf(m) !== null || threadChoice(m) !== null,
    othersMenu: (m) => choiceOf(m) !== null || threadChoice(m) !== null,
    hasSender: () => false,
    readOnly: false,
    saidOf: (m) => {
      const b = bodyOf(m);
      const gone = !!b.deletedAt;
      const edited = !gone && b.editedAt ? ` (edited ${hm(b.editedAt)})` : "";
      const keys = b.pinned ? "Pinned. Press E to edit. Unpin it before you delete it." : "Press E to edit or Delete to delete.";
      return `Your message, ${hm(m.at)}: ${noPeriod(gone ? tombstone(m, o.me) : b.text.trim())}${edited}. ${gone ? "" : `${noPeriod(channelDelivery(m.channel!).text)}. `}${whyNot(m) || keys}`;
    },
    focus,
    onEdit: startEdit,
    onDelete: askDelete,
    openMenu: (m, _which, _by, at) => setMenu({ key: `m:${m.id}`, at }),
    list: body,
    section,
  });
  const baseActs = useRowActs(ed, nav);
  const open = p.onOpenThread;
  // The reply count under a message opens its thread.
  const acts = useMemo(() => ({ ...baseActs, onThread: (id: string) => open(id) }), [baseActs, open]);

  const newest = messages[messages.length - 1]?.id ?? null;
  const oldest = t.rows[0]?.id ?? null;
  const newestRow = t.rows[t.rows.length - 1]?.id ?? null;
  // Gone for this viewer (they left it, it was archived, or it never was theirs): back to the list; read up to the newest message when something new is open; the newest in view.
  useThreadSettled(ed, { api: p.api, thread: c.thread, marks: o.me.person, loaded: t.loaded, status: t.error?.status, onGone: p.onGone, newest, oldest, newestRow, unread: c.unread + c.mentions });

  const send = async () => {
    const text = p.draft.trim();
    if (!text) return;
    setSending(true);
    setErr(null);
    try {
      const r = await p.api.sendGroupChannel(c.groupId, text);
      p.onDraft("");
      near.current = true;
      if (r.warnings.length) setErr(`Sent, but ${r.warnings.join(" ")}`);
      p.onSaid("Message sent.");
      // Both land together, so the sent message and the new counts are drawn once.
      await Promise.all([t.reload(), p.onChanged()]);
    } catch (e) {
      setErr(fail(e, "send", "Nothing was sent."));
    }
    setSending(false);
  };

  // The rows: a day divider before the first row of each day, a line where one happened, and the messages with the run they continue.
  // The records of an Admin's reads sit among them by time, permanent and never holding text (#1490).
  const entries: Entry[] = useMemo(() => [...t.rows, ...t.reads.map((read): Entry => ({ kind: "read", id: `read:${read.admin}:${read.startedAt}:${read.kind ?? "read"}`, at: read.startedAt, read }))].sort((a, b) => a.at - b.at), [t.rows, t.reads]);
  const conts = continuesRun(entries.map((r) => (r.kind === "message" ? { author: authorKey(asThread(r.message)), at: r.at } : { author: null, at: 0 })));
  const rows: ReactNode[] = [];
  let prev: Entry | null = null;
  let at = 0;
  entries.forEach((r, i) => {
    if (!prev || !sameDay(prev.at, r.at)) rows.push(<li key={`day-${r.at}`} className="ch-day"><span>{dayLabel(r.at, p.now)}</span></li>);
    prev = r;
    if (r.kind === "read") {
      rows.push(
        <li key={r.id} className="ch-rec" data-testid="chat-group-read-record" title={onDay(r.at)}>
          <span aria-hidden="true"><ChEye /></span>
          <span>{groupChannelRecordLine(r.read)}</span>
        </li>,
      );
      return;
    }
    if (r.kind === "line") {
      rows.push(
        <li key={r.id} className="ch-rec gc-line" data-testid="chat-group-line">
          <LineGlyph action={r.line.action} />
          <span>
            {groupChannelLineWords(r.line, c.name)}
            {r.line.action === "archived" || r.line.action === "unarchived" ? null : <> <span className="gc-when">{onDay(r.at)}</span></>}
          </span>
        </li>,
      );
      return;
    }
    const m = asThread(r.message);
    const mine = mineOf(m, o.me);
    const ref = agentRefOf(m, mine);
    const session = ref === null ? undefined : p.sessions[ref];
    rows.push(
      <Message
        key={m.id}
        m={m}
        re={replyOf(m, byId)}
        meId={o.me.id}
        meName={o.me.name}
        now={p.now}
        paused={false}
        owner={o.me.name}
        across={false}
        people={people}
        machine={null}
        agent={ref === null ? null : agentState(p.sessions, ref, null, false)}
        family={session?.modelFamily ?? null}
        model={session?.model ?? null}
        cont={conts[i]!}
        tab={nav.roving.itemProps(at).tabIndex}
        idx={at}
        marked={menu?.key === `m:${m.id}` || (mine && deleting?.id === m.id)}
        editing={mine && editing?.id === m.id ? editing : null}
        menu={mine ? (hasMenu(m, o.me) || choiceOf(m) !== null || threadChoice(m) !== null) && editing?.id !== m.id : choiceOf(m) !== null || threadChoice(m) !== null}
        sender={false}
        acts={acts}
      />,
    );
    at++;
  });

  const list = useMemo(() => channelMembers(c, p.sessions), [c, p.sessions]);
  const addresses: Address[] = useMemo(() => groupChannelAddresses(c), [c]);
  const openOwn = menu?.key.startsWith("m:") ? (byId.get(menu.key.slice(2)) ?? null) : null;
  // Yours: Edit, Pin or Unpin, Delete. Another's: Pin or Unpin (#1036); a group channel has no menu on a sender.
  const openMine = openOwn !== null && mineOf(openOwn, o.me);
  const openSpec = openOwn ? (openMine ? messageMenu(bodyOf(openOwn), choiceOf(openOwn), threadChoice(openOwn)) : othersMenu(openOwn.channel!.authorName, choiceOf(openOwn), null, threadChoice(openOwn))) : null;
  const pickOwn = (act: MenuAct) => {
    if (!openOwn) return;
    if (act === "open-thread") {
      closeMenu(false);
      open(openOwn.id);
    } else if (act === "pin-message" || act === "unpin-message" || act === "pin-thread" || act === "unpin-thread") {
      closeMenu(true);
      if (act === "pin-message" || act === "pin-thread") pins.acts.pin(openOwn.id);
      else pins.acts.unpin(openOwn.id);
    } else if (act === "delete-message") askDelete(openOwn.id);
    else if (act === "edit-message") startEdit(openOwn.id);
  };
  const deletingMsg = deleting ? (byId.get(deleting.id) ?? null) : null;
  // What the agents of this person may not do in it, in words: it does not stop the people, so the box stays on.
  const held = c.disconnected ? { word: c.disconnectedForEveryone ? "Agents disconnected for everyone" : "Your agents are disconnected", words: `Your agents here are disconnected: a message that names one of them is not sent to it. ${c.disconnectedForEveryone ? "Only an Admin can reconnect them" : "Reconnect them from the channel's menu"}.` } : c.paused ? { word: c.pausedForEveryone ? "Agents paused for everyone" : "Your agents are paused", words: `${c.pausedForEveryone ? "An Admin paused the agents in this channel" : "Your agents here are paused"}: a message that names one of them is not sent to it. ${c.pausedForEveryone ? "Only an Admin can resume them" : "Resume them from the channel's menu"}.` } : null;

  return (
    <>
      <section className="ch-thread" aria-labelledby="th-h" data-testid="chat-group-channel" ref={section} onKeyDown={nav.fromBox}>
        <button type="button" className="btn sm ch-back" onClick={p.onBack}>Back to the list</button>
        <div className="ch-head">
          <div className="ch-head-top">
            <h2 id="th-h" tabIndex={-1}>
              <span className="nm"><bdi>{c.name}</bdi></span>
              <span className="gc-hlock" title="Private"><ChLock /></span>
            </h2>
            {!reader && <ChatMembersStack members={list} open={p.members} controls="ch-members" onToggle={() => p.onMembers(!p.members)} />}
          </div>
          <div className="sub">
            <span>{reader ? `${reader.members} ${reader.members === 1 ? "member" : "members"}` : groupChannelSub(c)}</span>
            <span className="tag" data-testid="chat-group-private"><ChLock /> Private</span>
            <PinTag total={pins.strip.total} />
            {held && (
              <span className="tag warn" data-testid="chat-group-held">
                {c.disconnected ? <ChNo /> : <ChPause />} {held.word}
              </span>
            )}
          </div>
          <div className="sub">
            <span data-testid="chat-group-scope">
              {reader
                ? `Only the people in the group ${c.name} and the agents they join can post here. You are reading as an Admin, so you cannot send.`
                : `Only the people in the group ${c.name}, and the agents they join, can read and post here. An Admin can read it only after a warning, and every member is told.`}
            </span>
          </div>
        </div>
        <div className="ch-alert">
          {reader ? <AdminReadBanners name={c.name} note={t.read} onStop={reader.onStop} /> : <MemberReadBanner readers={liveReaders(c.adminReading, p.serverNow)} />}
          {p.alert}
          {pins.acts.error && (
            <div className="errbox" role="alert" data-testid="chat-pin-error">
              {pins.acts.error}
            </div>
          )}
          {pins.acts.dialog}
        </div>
        <ChatPinStrip
          label={c.name}
          items={pins.strip.items}
          total={pins.strip.total}
          me={me}
          busy={pins.acts.busy}
          controls="ch-members"
          onUnpin={pins.acts.unpin}
          onBlocked={nav.setSaid}
          onThread={open}
          onShowAll={() => {
            p.onTab("pinned");
            p.onMembers(true);
          }}
        />
        <ThreadBody bodyRef={body} near={near} error={t.error} loaded={t.loaded}>
            <div className="ch-flow">
              {t.older && (
                <div className="ch-earlier">
                  <button
                    type="button"
                    className="btn sm"
                    disabled={t.loadingEarlier}
                    onClick={() => {
                      grew.current = body.current?.scrollHeight ?? null;
                      void t.loadEarlier();
                    }}
                  >
                    Earlier messages
                  </button>
                </div>
              )}
              <div role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions" aria-atomic="false">
                <ol className="ch-msgs" {...nav.listProps}>{rows}</ol>
              </div>
              {messages.length === 0 && !reader && (
                <ChatIntro who={c.people.map((x) => x.name)} title={c.name}>
                  This private channel follows the group {c.name}: the people in the group are in it, and so is anyone an Admin adds to the group. Say something, or type @ to hand work to an agent.
                </ChatIntro>
              )}
            </div>
        </ThreadBody>
        <ChatComposer
          label={`Message ${c.name}`}
          draft={p.draft}
          onDraft={p.onDraft}
          off={reader ? "You are reading as an Admin, so there is no message box." : null}
          note={reader ? "Pause or disconnect the agents in it from the channel's menu." : held ? held.words : "Secrets are replaced before a message leaves this machine. Enter sends; Shift+Enter adds a line."}
          error={err}
          sending={sending}
          onSend={() => void send()}
          channel={c.id}
          addresses={addresses}
          loadAddresses={async () => {}}
          stateOf={(a: Address) => (a.sessionId && !a.disabled ? agentState(p.sessions, a.sessionId, null, true) : null)}
          familyOf={(a: Address) => (a.sessionId ? p.sessions[a.sessionId]?.modelFamily : undefined)}
        />
        {openOwn && openSpec && <ChatMenu key={openOwn.id} spec={openSpec} at={menu?.at} onPick={pickOwn} onClose={closeMenu} onBlocked={(act) => nav.setSaid(act === "delete-message" && !whyNot(openOwn) ? PINNED_WORDS : whyNot(openOwn))} closeOnScroll />}
        <span className="vh" role="status" aria-live="polite" data-testid="chat-msg-said">
          {nav.said}
        </span>
        {deleting && deletingMsg && (
          <DeleteMessageDialog
            text={bodyOf(deletingMsg).text}
            who={`It will be deleted for everyone in ${c.name}, and the agents there will not see it.`}
            error={deleting.error}
            busy={deleting.busy}
            onCancel={() => {
              setDeleting(null);
              refocus(deleting.id);
            }}
            onDelete={() => void doDelete()}
          />
        )}
      </section>
      {p.members && (
        <ChatSidePanel
          id="ch-members"
          label={c.name}
          tab={p.tab}
          onTab={p.onTab}
          onClose={() => p.onMembers(false)}
          // An Admin reading from outside has no member list here; the Pinned tab is theirs to unpin from.
          members={
            reader
              ? null
              : {
                  count: list.length,
                  view: (
                    <ChatMembersView
                      members={list}
                      action={<OwnAgents api={p.api} channel={c} overview={o} sessions={p.sessions} onChanged={p.onChanged} onSaid={p.onSaid} />}
                      partial={false}
                      menu={null}
                      mention={false}
                      reading={false}
                      onMenu={() => {}}
                      onMenuClose={() => {}}
                      onPick={() => {}}
                      plain
                    />
                  ),
                }
          }
          pinned={{ count: pins.strip.total, view: <ChatPinnedView api={p.api} place={place} rev={p.rev} me={me} busy={pins.acts.busy} onUnpin={pins.acts.unpin} onBlocked={nav.setSaid} onThread={open} /> }}
          thread={{
            view: (
              <ChatReplies
                api={p.api}
                rev={p.rev}
                landing={p.landing}
                root={p.root}
                onOpen={open}
                surface={{ kind: "gch", id: c.groupId, asAdmin: !!reader }}
                send={async (text, root) => {
                  const r = await p.api.sendGroupChannel(c.groupId, text, root);
                  return r.warnings.length ? `Sent, but ${r.warnings.join(" ")}` : null;
                }}
                composer={{ off: null, channel: c.id, addresses, loadAddresses: async () => {}, stateOf: (a: Address) => (a.sessionId && !a.disabled ? agentState(p.sessions, a.sessionId, null, true) : null), familyOf: (a: Address) => (a.sessionId ? p.sessions[a.sessionId]?.modelFamily : undefined) }}
                onChanged={p.onChanged}
                label={c.name}
                overview={o}
                sessions={p.sessions}
                now={p.now}
                people={people}
                readOnly={!!reader}
                delivery={{ paused: false, owner: o.me.name, across: false, heldBy: undefined }}
                machineOf={() => null}
              />
            ),
          }}
        />
      )}
    </>
  );
}
