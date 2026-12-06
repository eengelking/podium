// A group channel's thread (#1492, DECISIONS 88, mockup/podium-group-channels.html): the private channel of an Admin group of two or more people. It shows who is in it (the people of
// the group and the agents their owners joined), its messages and, merged among them by time, the lines that say who was added or removed and when it was archived or unarchived.
// Only a current member reads or writes it; the page lists no channel that is archived or that the viewer left. It reads again whenever the console's content-free `chat` signal
// moves, as every thread of Chat does. A message is drawn by the same row as a channel's, and its text is only ever drawn as text. An Admin's read is #1490, not this file.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RespondError } from "../respondApi";
import type { Landing } from "../landing";
import { failReason } from "../useMyPeers";
import { authorKey, channelDelivery, continuesRun, dayLabel, groupChannelAddresses, groupChannelLineWords, groupChannelSub, onDay, plain, sameDay, type Address, type ChannelMessage, type ChatApi, type ChatOverview, type GroupChannelInfo } from "../chatData";
import { useGroupChannel, type GroupChannelRow, type ThreadMessage } from "../useChat";
import type { SessionView } from "../types";
import { ChatAvatar } from "./ChatAvatar";
import { ChatComposer } from "./ChatComposer";
import { ChatIntro } from "./ChatIntro";
import { ChatMembersPanel, ChatMembersStack, STATE_WORD, type Member } from "./ChatMembers";
import { ChatMenu, messageMenu, type MenuAt } from "./ChatMenu";
import { agentState } from "./ChatSidebar";
import { ChLock, ChPause, ChNo } from "./ChatIcons";
import { DeleteMessageDialog, Message, agentRefOf, bodyOf, hasMenu, mineOf, noPeriod, replyOf, tombstone, whyNot, type MessageActs } from "./ChatThread";
import { useOwnMessageNav } from "./useOwnMessageNav";
import { hm } from "../trafficData";

/** A line's small shape: a plus for someone added, a minus for someone removed, a lock for the archive and its undoing. The words carry the meaning, so the shape is decoration. */
function LineGlyph({ action }: { action: "added" | "removed" | "archived" | "unarchived" }) {
  return (
    <svg className="gc-kind" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="6" />
      {action === "added" || action === "unarchived" ? <path d="M8 5.2v5.6M5.2 8h5.6" /> : <path d="M5.2 8h5.6" />}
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

const fail = (e: unknown, what: string, stays: string): string => (e instanceof RespondError && e.status < 500 ? e.message : `Could not ${what}: ${plain(failReason(e))}. ${stays} Try again.`);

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
}

export function ChatGroupChannel(p: GroupChannelProps) {
  const c = p.channel;
  const o = p.overview;
  const t = useGroupChannel(p.api, c.groupId, p.rev, p.landing);
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; error: string | null; busy: boolean } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; error: string | null; busy: boolean } | null>(null);
  const [menu, setMenu] = useState<{ key: string; at: MenuAt } | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const near = useRef(true);
  const grew = useRef<number | null>(null);
  const lastNewest = useRef<string | null>(null);
  const lastOldest = useRef<string | null>(null);
  const refocus = (id: string) => setFocus((f) => ({ id, n: (f?.n ?? 0) + 1 }));

  const messages = useMemo(() => t.rows.flatMap((r) => (r.kind === "message" ? [asThread(r.message)] : [])), [t.rows]);
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  const names = c.people.map((x) => x.name);
  const namesKey = JSON.stringify(names);
  // The same array until a name changes, so a row is not drawn again for a new list.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `names` is read as its own text
  const people = useMemo(() => names, [namesKey]);

  const save = async (id: string, text: string) => {
    const was = byId.get(id)?.channel?.text ?? "";
    if (text.trim() === was.trim()) {
      setEditing(null);
      return refocus(id);
    }
    setEditing({ id, error: null, busy: true });
    try {
      const r = await p.api.editGroupChannelMessage(c.groupId, id, text.trim());
      t.patch(r.message);
      setEditing(null);
      refocus(id);
    } catch (e) {
      setEditing({ id, error: fail(e, "save", "Your message is unchanged."), busy: false });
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

  const nav = useOwnMessageNav<ThreadMessage>({
    messages,
    isMine: (m) => mineOf(m, o.me),
    whyNot,
    hasMenu: (m) => hasMenu(m, o.me),
    hasSender: () => false,
    readOnly: false,
    saidOf: (m) => {
      const b = bodyOf(m);
      const gone = !!b.deletedAt;
      const edited = !gone && b.editedAt ? ` (edited ${hm(b.editedAt)})` : "";
      return `Your message, ${hm(m.at)}: ${noPeriod(gone ? tombstone(m, o.me) : b.text.trim())}${edited}. ${gone ? "" : `${noPeriod(channelDelivery(m.channel!).text)}. `}${whyNot(m) || "Press E to edit or Delete to delete."}`;
    },
    focus,
    onEdit: startEdit,
    onDelete: askDelete,
    openMenu: (m, _which, _by, at) => setMenu({ key: `m:${m.id}`, at }),
    list: body,
    section,
  });
  const acts = useMemo<MessageActs>(
    () => ({
      onSave: (id, text) => void live.current(id, text),
      onCancel: (id) => {
        setEditing(null);
        refocus(id);
      },
      onContext: nav.acts.onContext,
      onSender: nav.acts.onSender,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- nav.acts never changes
    [],
  );

  // The channel is gone for this viewer (they left it, it was archived, or it never was theirs): back to the list.
  useEffect(() => {
    if (t.loaded && t.error?.status === 404) p.onGone();
  }, [t.loaded, t.error, p]);

  // Read up to the newest message when something new is open.
  const newest = messages[messages.length - 1]?.id ?? null;
  const oldest = t.rows[0]?.id ?? null;
  const newestRow = t.rows[t.rows.length - 1]?.id ?? null;
  const unread = c.unread + c.mentions;
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!o.me.person || !t.loaded || !newest || unread === 0) return;
    const mark = `${newest}|${unread}`;
    if (marked.current === mark) return;
    marked.current = mark;
    void p.api.markRead(c.thread, newest).catch(() => {});
  }, [p.api, c.thread, o.me.person, t.loaded, newest, unread]);

  // The newest row is in view when something new arrives, unless the person has scrolled up; earlier rows that come in above keep the place being read.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    if (grew.current !== null && oldest !== lastOldest.current) el.scrollTop += el.scrollHeight - grew.current;
    else if (newestRow !== lastNewest.current && near.current) el.scrollTop = el.scrollHeight;
    grew.current = null;
    lastNewest.current = newestRow;
    lastOldest.current = oldest;
  });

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

  const doDelete = async () => {
    if (!deleting) return;
    const { id } = deleting;
    setDeleting({ id, error: null, busy: true });
    try {
      const r = await p.api.deleteGroupChannelMessage(c.groupId, id);
      t.patch(r.message);
      setDeleting(null);
      refocus(id);
    } catch (e) {
      setDeleting({ id, error: fail(e, "delete", "Your message is still there."), busy: false });
    }
  };

  // The rows: a day divider before the first row of each day, a line where one happened, and the messages with the run they continue.
  const conts = continuesRun(t.rows.map((r) => (r.kind === "message" ? { author: authorKey(asThread(r.message)), at: r.at } : { author: null, at: 0 })));
  const rows: ReactNode[] = [];
  let prev: GroupChannelRow | null = null;
  let at = 0;
  t.rows.forEach((r, i) => {
    if (!prev || !sameDay(prev.at, r.at)) rows.push(<li key={`day-${r.at}`} className="ch-day"><span>{dayLabel(r.at, p.now)}</span></li>);
    prev = r;
    if (r.kind === "line") {
      rows.push(
        <li key={r.id} className="ch-rec gc-line" data-testid="chat-group-line">
          <LineGlyph action={r.line.action} />
          <span>
            {groupChannelLineWords(r.line, c.name)}
            {r.line.action === "added" || r.line.action === "removed" ? <> <span className="gc-when">{onDay(r.at)}</span></> : null}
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
        marked={mine && (menu?.key === `m:${m.id}` || deleting?.id === m.id)}
        editing={mine && editing?.id === m.id ? editing : null}
        menu={mine && hasMenu(m, o.me) && editing?.id !== m.id}
        sender={false}
        acts={acts}
      />,
    );
    at++;
  });

  const list = useMemo(() => channelMembers(c, p.sessions), [c, p.sessions]);
  const addresses: Address[] = useMemo(() => groupChannelAddresses(c), [c]);
  const openOwn = menu?.key.startsWith("m:") ? (byId.get(menu.key.slice(2)) ?? null) : null;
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
            <ChatMembersStack members={list} open={p.members} controls="ch-members" onToggle={() => p.onMembers(!p.members)} />
          </div>
          <div className="sub">
            <span>{groupChannelSub(c)}</span>
            <span className="tag" data-testid="chat-group-private"><ChLock /> Private</span>
            {held && (
              <span className="tag warn" data-testid="chat-group-held">
                {c.disconnected ? <ChNo /> : <ChPause />} {held.word}
              </span>
            )}
          </div>
          <div className="sub">
            <span data-testid="chat-group-scope">Only the people in the group {c.name}, and the agents they join, can read and post here.</span>
          </div>
        </div>
        <div className="ch-alert">{p.alert}</div>
        <div
          className="ch-body"
          ref={body}
          role="region"
          tabIndex={0} /* NOSONAR S6845: a focusable scroll region, by design (the same as the thread of a channel) */
          aria-label="Messages, oldest first"
          onScroll={(e) => {
            const el = e.currentTarget;
            near.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
          }}
        >
          {t.error && t.error.status !== 404 && <div className="errbox" role="alert">Could not load the messages: {t.error.text}. It reads again when something changes.</div>}
          {!t.loaded ? (
            <div className="hint">Loading…</div>
          ) : (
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
              {messages.length === 0 && (
                <ChatIntro who={c.people.map((x) => x.name)} title={c.name}>
                  This private channel follows the group {c.name}: the people in the group are in it, and so is anyone an Admin adds to the group. Say something, or type @ to hand work to an agent.
                </ChatIntro>
              )}
            </div>
          )}
        </div>
        <ChatComposer
          label={`Message ${c.name}`}
          draft={p.draft}
          onDraft={p.onDraft}
          off={null}
          note={held ? held.words : "Secrets are replaced before a message leaves this machine. Enter sends; Shift+Enter adds a line."}
          error={err}
          sending={sending}
          onSend={() => void send()}
          channel={c.id}
          addresses={addresses}
          loadAddresses={async () => {}}
          stateOf={(a: Address) => (a.sessionId && !a.disabled ? agentState(p.sessions, a.sessionId, null, true) : null)}
          familyOf={(a: Address) => (a.sessionId ? p.sessions[a.sessionId]?.modelFamily : undefined)}
        />
        {openOwn && <ChatMenu key={openOwn.id} spec={messageMenu(bodyOf(openOwn))} at={menu?.at} onPick={(act) => (act === "delete-message" ? askDelete(openOwn.id) : startEdit(openOwn.id))} onClose={closeMenu} onBlocked={() => nav.setSaid(whyNot(openOwn))} closeOnScroll />}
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
        <ChatMembersPanel
          id="ch-members"
          label={c.name}
          members={list}
          action={<OwnAgents api={p.api} channel={c} overview={o} sessions={p.sessions} onChanged={p.onChanged} onSaid={p.onSaid} />}
          partial={false}
          menu={null}
          mention={false}
          reading={false}
          onMenu={() => {}}
          onMenuClose={() => {}}
          onPick={() => {}}
          onClose={() => p.onMembers(false)}
          plain
        />
      )}
    </>
  );
}
