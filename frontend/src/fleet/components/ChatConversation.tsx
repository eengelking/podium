// A conversation of people and agents (#1278, DECISIONS 74, mockup/podium-chat-person-dm.html): the thread of a Direct Message that is between people, with no agent
// in it unless a person added one. It is read only by its members; an Admin reads one only when an agent is in it, and then everyone in it is told. Message text is
// only ever drawn as text. The page reads it again whenever the console's content-free `chat` signal moves.
import { memo, useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import type { Landing } from "../landing";
import { conversationAddresses, conversationDelivery, conversationFor, conversationName, conversationSummary, dayLabel, liveReaders, plain, sameDay, stamp, type Address, type ChatApi, type ChatOverview, type ConversationInfo, type ConversationMessage } from "../chatData";
import { useConversation } from "../useChat";
import type { SessionView } from "../types";
import { AdminTags } from "./ChatAdmin";
import { ChatAvatar } from "./ChatAvatar";
import { ChatComposer } from "./ChatComposer";
import { ChatMembersStack, ChatMembersView, type Member } from "./ChatMembers";
import { agentState, ConversationAvatar } from "./ChatSidebar";
import { ChatIntro } from "./ChatIntro";
import { ChatMenu, PINNED_WORDS, agentMenu, messageMenu, othersMenu, personMenu, type MenuAct, type MenuAt, type MenuSpec } from "./ChatMenu";
import { ChatPinStrip, ChatPinnedView, PinBy, PinTag, usePins, type PinPlace } from "./ChatPins";
import { ChatSidePanel, type SideTab } from "./ChatSidePanel";
import { useOwnMessageNav } from "./useOwnMessageNav";
import { ThreadBody, fail, useRowActs, useThreadEditing, useThreadSettled } from "./useThreadEditing";
import { StateIcon } from "./Chips";
import { Editor, Text, DeleteMessageDialog } from "./ChatThread";
import { ChAt, ChClock, ChGroup, ChInfo, ChLock, ChNo, ChTrash } from "./ChatIcons";
import { hm } from "../trafficData";

const KEEP_ALIVE_MS = 15_000;

/** The members of a conversation as the shared members panel lists them. */
function conversationMembers(c: ConversationInfo, sessions: Record<string, SessionView>): Member[] {
  return c.members.map((m, i) => ({
    key: `${m.kind}:${m.name}:${i}`,
    kind: m.you ? "you" : m.kind,
    name: m.name,
    line: m.kind === "agent" ? (m.ended ? "Agent, ended" : "Agent") : m.you ? "You" : m.addedBy ? `Added by ${m.addedBy}` : "Started it",
    state: null,
    word: m.ended ? "Ended" : null,
    ...(m.kind === "agent" ? { family: Object.values(sessions).find((s) => s.name === m.name)?.modelFamily } : {}),
  }));
}


/** What every row does, as one object that keeps its identity and acts on the page's latest props, so a row that is not drawn again is never stale (#1296). */
interface RowActs {
  onSave: (id: string, text: string) => void;
  onCancel: (id: string) => void;
  onContext: (m: ConversationMessage, e: MouseEvent<HTMLElement>) => void;
  onSender: (m: ConversationMessage, at: MenuAt) => void;
}

/** Whether the viewer wrote a message, and whether it has a menu: it stands, and the server either lets you change it or says why not (#1269, #1345). */
const hasMenu = (m: ConversationMessage): boolean => m.author.you && m.deletedAt === null && (m.canChange || !!m.changeWhy);
/** Why one of your own messages cannot be edited or deleted now, or "" when it can. */
const whyNot = (m: ConversationMessage): string => (m.deletedAt !== null ? "There is nothing left to change." : m.canChange ? "" : (m.changeWhy ?? "This message cannot be changed."));

/** One message. Its props are the message object and plain values, never an object new on each render, so `memo` skips it unless it or what it shows changed (#1296). */
const Row = memo(function Row({ m, cont, meName, now, tab, idx, marked, editing, menu, sender, acts }: { m: ConversationMessage; cont: boolean; meName: string; now: number; tab: number; idx: number; marked: boolean; editing: { error: string | null; busy: boolean } | null; menu: boolean; sender: boolean; acts: RowActs }) {
  const mine = m.author.you;
  const gone = m.deletedAt !== null;
  const pin = !gone ? (m.pinned ?? null) : null;
  return (
    <li
      className={`ch-msg${mine ? " mine" : ""}${cont ? " cont" : " first"}${marked ? " menu-open ch-sel" : ""}${editing ? " editing" : ""}${pin ? " pn-on" : ""}`}
      data-testid="chat-message"
      aria-haspopup={menu ? "menu" : undefined}
      onContextMenu={menu ? (e) => acts.onContext(m, e) : undefined}
      tabIndex={tab}
      data-roving={idx}
    >
      {cont ? (
        <span className="ch-gut" aria-hidden="true" title={new Date(m.createdAt).toLocaleString()}>{hm(m.createdAt)}</span>
      ) : (
        // A right-click on the avatar opens its sender's menu at the pointer; the keyboard reaches it from the message (Enter, the ContextMenu key, Shift+F10).
        <span
          className="ch-gut"
          onContextMenu={
            sender
              ? (e) => {
                  e.preventDefault();
                  // The avatar's menu is the sender's alone; the message's own (Pin message, #1036) is a right-click on the message.
                  e.stopPropagation();
                  acts.onSender(m, { x: e.clientX, y: e.clientY, from: e.currentTarget.closest("li") });
                }
              : undefined
          }
        >
          <ChatAvatar kind={mine ? "you" : m.author.kind} name={mine ? meName : m.author.name} size={40} />
        </span>
      )}
      <div className="ch-col">
        {!cont ? (
          <div className="ch-mh">
            <span className={`who${mine ? " me" : ""}`}><bdi>{mine ? "You" : m.author.name}</bdi></span>
            <span className="at" title={new Date(m.createdAt).toLocaleString()}>{stamp(m.createdAt, now)}</span>
            {pin && <PinBy pin={pin} />}
          </div>
        ) : (
          pin && (
            <div className="ch-mh">
              <PinBy pin={pin} />
            </div>
          )
        )}
        {gone ? (
          <div className="ed-del"><ChTrash />{mine ? "You deleted this message." : `${m.author.name} deleted this message.`}</div>
        ) : editing ? (
          <Editor initial={m.text} error={editing.error} busy={editing.busy} onSave={(text) => acts.onSave(m.id, text)} onCancel={() => acts.onCancel(m.id)} />
        ) : (
          <div className="ch-tx">
            <Text text={m.text} />
            {m.editedAt ? <span className="ed-edited" title={new Date(m.editedAt).toLocaleString()}>edited {hm(m.editedAt)}</span> : null}
          </div>
        )}
        {!gone && !editing && (() => {
          // Who it was for, and what became of it for each agent it was handed to (#1282). A message with no agent to hand it to keeps no such line.
          const who = conversationFor(m);
          const dl = conversationDelivery(m);
          if (!who && !dl) return null;
          return (
            <>
              {who && (
                <div className="ch-for" data-testid="chat-for">
                  {who.everyone ? <ChGroup /> : <ChAt />}
                  <span>{who.text}</span>
                </div>
              )}
              {dl && (
                <div className="ch-st" data-testid="chat-delivery">
                  <span className={`s ${dl.state}`}>
                    {dl.state === "done" ? <StateIcon kind="done" /> : dl.state === "wait" ? <ChClock /> : <ChNo />}
                    <span>{dl.text}</span>
                  </span>
                </div>
              )}
            </>
          );
        })()}
      </div>
    </li>
  );
});

export interface ConversationProps {
  api: ChatApi;
  id: string;
  overview: ChatOverview;
  sessions: Record<string, SessionView>;
  rev: number;
  /** The Chat page's clock: the date, which is all a message prints of the time, so a read does not draw the rows again. */
  now: number;
  /** The server's clock at the last read, for hiding an Admin's reading that has ended. */
  serverNow: number;
  /** The Landing the page's reads share, so the overview and this conversation are drawn once for one signal (#1311). */
  landing: Landing;
  /** An Admin is reading this person's conversations: nothing can be sent. */
  readAs: string | null;
  members: boolean;
  onMembers: (open: boolean) => void;
  /** Which tab of the right panel shows (#1036). */
  tab: SideTab;
  onTab: (t: SideTab) => void;
  onBack: () => void;
  /** The conversation was left or no longer exists: the page goes back to the list. */
  onGone: () => void;
  /** Leaves it, as the row's menu does: the page says so, or says why not, and goes back to the list. */
  onLeave: () => void;
  leaving: boolean;
  /** The page's own confirmations and errors, above the messages, as every thread has them. */
  alert: ReactNode;
  /** What is typed in the box, kept by the page for each thread so it survives a switch. */
  draft: string;
  onDraft: (text: string) => void;
  /** A sender's menu: a person's Message opens New direct message to them, an agent's opens a message to it. */
  onMessagePerson: (name: string, from: HTMLElement | null) => void;
  onMessageAgent: (sessionId: string, name: string, from: HTMLElement | null) => void;
  /** Stops an Admin's reading of this person's conversations. */
  onStopReading: () => void;
  /** Opens the dialog that adds people or agents to this conversation. */
  onAdd: () => void;
  /** The page reads again (the overview's counts). */
  onChanged: () => Promise<void>;
  onSaid: (words: string) => void;
}

export function ChatConversation(p: ConversationProps) {
  const t = useConversation(p.api, p.id, p.rev, p.landing);
  const o = p.overview;
  const listed = (o.conversations ?? []).find((c) => c.id === p.id) ?? null;
  const info = t.info ?? listed;
  const ro = p.readAs !== null;
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const ed = useThreadEditing<ConversationMessage>({ wasText: (id) => t.messages.find((m) => m.id === id)?.text ?? "", edit: async (id, text) => (await p.api.editConversationMessage(p.id, id, text)).message, patch: (m) => t.patch(m), remove: async (id) => (await p.api.deleteConversationMessage(p.id, id)).message });
  const { editing, deleting, setDeleting, menu, setMenu, focus, refocus, section, body, near, grew, startEdit, askDelete, closeMenu, doDelete } = ed;


  const members = useMemo(() => (info ? conversationMembers(info, p.sessions) : []), [info, p.sessions]);
  const senderRef = (m: ConversationMessage): { person: boolean; ref: string } | null => {
    if (m.author.you) return null;
    if (m.author.kind === "person") return { person: true, ref: m.author.name };
    const sid = info?.members.find((x) => x.kind === "agent" && x.name === m.author.name)?.sessionId ?? null;
    return sid ? { person: false, ref: sid } : null;
  };
  // Pins (#1036), through the conversation's own route. An Admin reading it unpins and never pins.
  const place = useMemo<PinPlace>(() => ({ path: `/conversations/${encodeURIComponent(p.id)}`, owner: null, label: "this conversation" }), [p.id]);
  const me = { id: o.me.id, admin: o.me.admin };
  const pins = usePins(p.api, place, p.rev, me, ro, (s) => nav.setSaid(s));
  const choiceOf = (m: ConversationMessage) => pins.choice(m.pinned, m.deletedAt !== null);
  const nav = useOwnMessageNav<ConversationMessage>({
    messages: t.messages,
    isMine: (m) => m.author.you,
    whyNot,
    whyNotDelete: (m) => (m.pinned ? PINNED_WORDS : ""),
    hasMenu: (m) => hasMenu(m) || choiceOf(m) !== null,
    othersMenu: (m) => choiceOf(m) !== null,
    hasSender: (m) => senderRef(m) !== null,
    readOnly: ro,
    saidOf: (m) => {
      const dl = conversationDelivery(m);
      const gone = m.deletedAt !== null;
      const keys = m.pinned ? "Pinned. Press E to edit. Unpin it before you delete it." : "Press E to edit or Delete to delete.";
      return `Your message, ${hm(m.createdAt)}: ${gone ? "You deleted this message" : plain(m.text.trim())}${!gone && m.editedAt ? ` (edited ${hm(m.editedAt)})` : ""}. ${!gone && dl ? `${plain(dl.text)}. ` : ""}${whyNot(m) || keys}`;
    },
    focus,
    onEdit: startEdit,
    onDelete: askDelete,
    openMenu: (m, which, _by, at) => setMenu({ key: which === "own" ? `m:${m.id}` : `t:${m.id}`, at }),
    list: body,
    section,
  });
  const acts = useRowActs(ed, nav);

  const newest = t.messages[t.messages.length - 1]?.id ?? null;
  const oldest = t.messages[0]?.id ?? null;
  const unread = (listed?.unread ?? 0) + (listed?.mentions ?? 0);
  // Gone for this viewer (left, deleted, or never theirs): back to the list; read up to the newest message when something new is open; the newest in view.
  useThreadSettled(ed, { api: p.api, thread: `convo:${p.id}`, marks: !ro && o.me.person, loaded: t.loaded, status: t.error?.status, onGone: p.onGone, newest, oldest, newestRow: newest, unread });

  // An Admin's open conversation says every 15 seconds that it is still being read.
  useEffect(() => {
    if (!ro || !t.loaded || t.error) return;
    const ping = () => {
      if (document.visibilityState === "hidden") return;
      p.api.readingConversation(p.id).catch(() => {});
    };
    const timer = setInterval(ping, KEEP_ALIVE_MS);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [p.api, p.id, ro, t.loaded, t.error]);

  if (!info) return <section className="ch-thread" aria-label="Conversation"><div className="hint">{t.error ? `Could not load the conversation: ${t.error.text}.` : "Loading…"}</div></section>;

  const title = conversationName(info);
  const readers = ro ? [] : liveReaders(listed?.adminReading ?? [], p.serverNow);

  const send = async () => {
    const text = p.draft.trim();
    if (!text) return;
    setSending(true);
    setErr(null);
    try {
      const r = await p.api.sendConversation(p.id, text);
      p.onDraft("");
      near.current = true;
      if (r.skipped.length) setErr(`Sent, but ${r.skipped.join(" ")}`);
      p.onSaid("Message sent.");
      // Both land together, so the sent message and the new counts are drawn once.
      await Promise.all([t.reload(), p.onChanged()]);
    } catch (e) {
      setErr(fail(e, "send", "Nothing was sent."));
    }
    setSending(false);
  };

  const stopped = ro ? "You are reading as an Admin, so nothing can be sent here." : !o.me.person ? "Only a person in a conversation can write in it." : null;
  const rows: ReactNode[] = [];
  let prev: ConversationMessage | null = null;
  let at = 0;
  for (const m of t.messages) {
    if (!prev || !sameDay(prev.createdAt, m.createdAt)) rows.push(<li key={`day-${m.createdAt}`} className="ch-day"><span>{dayLabel(m.createdAt, p.now)}</span></li>);
    const cont = !!prev && prev.author.name === m.author.name && prev.author.kind === m.author.kind && m.createdAt - prev.createdAt < 5 * 60_000 && sameDay(prev.createdAt, m.createdAt);
    const yours = m.author.you && !ro;
    rows.push(
      <Row
        key={m.id}
        m={m}
        cont={cont}
        meName={o.me.name}
        now={p.now}
        tab={nav.roving.itemProps(at).tabIndex}
        idx={at}
        marked={menu?.key === `m:${m.id}` || (yours && deleting?.id === m.id)}
        editing={yours && editing?.id === m.id ? editing : null}
        menu={yours ? (hasMenu(m) || choiceOf(m) !== null) && editing?.id !== m.id : !m.author.you && choiceOf(m) !== null}
        sender={senderRef(m) !== null}
        acts={acts}
      />,
    );
    at++;
    prev = m;
  }

  const withAgent = info.hasAgent;
  // An agent that ended for good stays listed, marked, with a line in the thread (#1283); the people in it can keep writing.
  const ended = info.members.filter((m) => m.kind === "agent" && m.ended);
  const stayers = info.members.filter((m) => m.kind === "person").map((m) => (m.you ? "You" : m.name)).join(" and ");
  const addresses = conversationAddresses(info);
  const introWho = [...new Set([o.me.name, ...info.members.filter((m) => !m.you).map((m) => m.name)])];
  const openOwn = menu?.key.startsWith("m:") ? (t.messages.find((m) => m.id === menu.key.slice(2)) ?? null) : null;
  const openSenderMsg = menu?.key.startsWith("t:") ? (t.messages.find((m) => m.id === menu.key.slice(2)) ?? null) : null;
  const openSender = openSenderMsg ? senderRef(openSenderMsg) : null;
  const senderOpts = { reading: ro };
  const senderSpec = (m: ConversationMessage, s: { person: boolean; ref: string }): MenuSpec => (s.person ? personMenu(m.author.name, senderOpts) : agentMenu(m.author.name, s.ref, agentState(p.sessions, s.ref, null, false), true, senderOpts));
  const sendTo = (act: MenuAct, m: ConversationMessage | null, s: { person: boolean; ref: string } | null) => {
    const from = menu?.at.from ?? null;
    setMenu(null);
    if (act !== "message" || !m || !s) return;
    if (s.person) p.onMessagePerson(m.author.name, from);
    else p.onMessageAgent(s.ref, m.author.name, from);
  };
  const pickSender = (act: MenuAct) => sendTo(act, openSenderMsg, openSender);
  // Yours: Edit, Pin or Unpin, Delete. Another's: Pin or Unpin and then its sender's items (#1036).
  const openMine = openOwn !== null && openOwn.author.you && !ro;
  const ownSender = openOwn && !openMine ? senderRef(openOwn) : null;
  const openSpec = openOwn ? (openMine ? messageMenu(openOwn, choiceOf(openOwn)) : othersMenu(openOwn.author.name, choiceOf(openOwn), ownSender ? senderSpec(openOwn, ownSender) : null)) : null;
  const pickOwn = (act: MenuAct) => {
    if (!openOwn) return;
    if (act === "pin-message" || act === "unpin-message") {
      closeMenu(true);
      if (act === "pin-message") pins.acts.pin(openOwn.id);
      else pins.acts.unpin(openOwn.id);
    } else if (!openMine) sendTo(act, openOwn, ownSender);
    else if (act === "delete-message") askDelete(openOwn.id);
    else if (act === "edit-message") startEdit(openOwn.id);
  };
  return (
    <>
      <section className="ch-thread" aria-labelledby="th-h" data-testid="chat-conversation" ref={section} onKeyDown={nav.fromBox}>
        <button type="button" className="btn sm ch-back" onClick={p.onBack}>Back to the list</button>
        <div className="ch-head">
          <div className="ch-head-top">
            <h2 id="th-h" tabIndex={-1}>
              <ConversationAvatar c={info} />
              <span className="nm"><bdi>{title}</bdi></span>
            </h2>
            {!ro && <button type="button" className="btn sm" disabled={p.leaving} onClick={p.onLeave}>Leave conversation</button>}
            <ChatMembersStack members={members} open={p.members} controls="ch-members" onToggle={() => p.onMembers(!p.members)} />
          </div>
          <div className="sub">
            <span>{t.total} {t.total === 1 ? "message" : "messages"}</span>
            {ended.map((m) => (
              <span className="tag" key={`ended-${m.name}`} data-testid="chat-conversation-ended">
                <ChNo />
                <span>
                  <bdi>{m.name}</bdi>: Ended. It can no longer be written to.
                </span>
              </span>
            ))}
            <PinTag total={pins.strip.total} />
            <AdminTags readers={readers} pause={null} />
          </div>
          <div className="sub">
            <span data-testid="chat-conversation-privacy">
              {withAgent ? null : <ChLock />}{" "}
              {withAgent ? conversationSummary(info) : `Only ${info.members.length === 2 ? "you and " + title : "you and these " + (info.members.length - 1) + " people"} can read this. An Admin cannot.`}
            </span>
          </div>
        </div>
        {ro && (
          <div className="ch-nav ro crit" role="status">
            <b>Reading {p.readAs}&apos;s conversation as an Admin. You cannot send here.</b> {p.readAs} and everyone in it is told while you read, and a line stays in the conversation afterward.
          </div>
        )}
        <div className="ch-alert">
          {p.alert}
          {pins.acts.error && (
            <div className="errbox" role="alert" data-testid="chat-pin-error">
              {pins.acts.error}
            </div>
          )}
        </div>
        <ChatPinStrip
          label={title}
          items={pins.strip.items}
          total={pins.strip.total}
          me={me}
          busy={pins.acts.busy}
          controls="ch-members"
          onUnpin={pins.acts.unpin}
          onBlocked={nav.setSaid}
          onShowAll={() => {
            p.onTab("pinned");
            p.onMembers(true);
          }}
        />
        <ThreadBody bodyRef={body} near={near} error={t.error} loaded={t.loaded}>
            <div className="ch-flow">
              <div className="ch-earlier">
                <span role="status">Showing {t.messages.length} of {t.total}</span>
                {t.older && (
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
                )}
              </div>
              <div role="log" aria-label="Messages" aria-live="polite" aria-relevant="additions" aria-atomic="false">
                <ol className="ch-msgs" {...nav.listProps}>{rows}</ol>
                {ended.length > 0 && (
                  <ol className="ch-msgs">
                    {ended.map((m) => (
                      <li className="ch-rec" key={`ended-line-${m.name}`} data-testid="chat-conversation-ended-line">
                        <ChInfo />
                        <span>
                          <bdi>{m.name}</bdi> ended. This direct message has been concluded for <bdi>{m.name}</bdi>. {stayers} can keep writing here.
                        </span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
              {t.messages.length === 0 && (
                <ChatIntro who={introWho} title={title}>
                  {withAgent ? "Say something. Each agent in it is handed what you write." : "Say something. They see it in Chat when they next open it, whether or not an orchestrator of theirs is running."}
                </ChatIntro>
              )}
            </div>
        </ThreadBody>
        <ChatComposer
          label={`Message ${title}`}
          draft={p.draft}
          onDraft={p.onDraft}
          off={stopped}
          offWord={ro ? "An Admin cannot send here" : "Read only"}
          note={withAgent ? "Each agent in it is handed this when its turn ends. Secrets are replaced before a message leaves this machine." : "Secrets are replaced before a message leaves this machine."}
          error={err}
          sending={sending}
          onSend={() => void send()}
          channel={withAgent && !ro ? p.id : null}
          addresses={addresses}
          loadAddresses={async () => {}}
          stateOf={(a: Address) => (a.sessionId && !a.disabled ? agentState(p.sessions, a.sessionId, null, true) : null)}
          familyOf={(a: Address) => (a.sessionId ? p.sessions[a.sessionId]?.modelFamily : undefined)}
          {...(ro ? { noteAction: <button type="button" className="btn sm" data-testid="chat-stop-reading-thread" onClick={p.onStopReading}>Stop reading</button> } : {})}
        />
        {openSender && openSenderMsg && <ChatMenu spec={senderSpec(openSenderMsg, openSender)} at={menu?.at} onPick={pickSender} onClose={closeMenu} />}
        {openOwn && openSpec && <ChatMenu key={openOwn.id} spec={openSpec} at={menu?.at} onPick={pickOwn} onClose={closeMenu} onBlocked={(act) => nav.setSaid(act === "delete-message" && !whyNot(openOwn) ? PINNED_WORDS : whyNot(openOwn))} closeOnScroll />}
        <span className="vh" role="status" aria-live="polite" data-testid="chat-msg-said">
          {nav.said}
        </span>
        {deleting && (() => {
          const m = t.messages.find((x) => x.id === deleting.id);
          return m ? <DeleteMessageDialog text={m.text} who={`It will be deleted for everyone in ${title}.`} error={deleting.error} busy={deleting.busy} onCancel={() => { setDeleting(null); refocus(deleting.id); }} onDelete={() => void doDelete()} /> : null;
        })()}
      </section>
      {p.members && (
        <ChatSidePanel
          id="ch-members"
          label={title}
          tab={p.tab}
          onTab={p.onTab}
          onClose={() => p.onMembers(false)}
          members={{
            count: members.length,
            view: (
              <ChatMembersView
                members={members}
                partial={false}
                menu={null}
                mention={false}
                reading={ro}
                onMenu={() => {}}
                onMenuClose={() => {}}
                onPick={() => {}}
                plain
                {...(!ro && o.me.person ? { action: <button type="button" className="btn sm" onClick={p.onAdd}>Add people or agents</button> } : {})}
              />
            ),
          }}
          pinned={{ count: pins.strip.total, view: <ChatPinnedView api={p.api} place={place} rev={p.rev} me={me} busy={pins.acts.busy} onUnpin={pins.acts.unpin} onBlocked={nav.setSaid} /> }}
        />
      )}
    </>
  );
}
