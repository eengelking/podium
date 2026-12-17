// Chat (#1034, SPEC 7.1 and 7.7, mockup/podium-chat.html): a console page laid out like Slack or Teams. It replaces Traffic (#347).
// Three audiences, three stores, never shown in one list: Channels (General for everyone signed in, My group for a person and
// their own agents), Direct Messages (read only by their owner and an Admin) and People and agents (to start a message with).
// The page reads again whenever the console's content-free `chat` signal moves `rev`. Message text is only ever drawn as text.
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { chatThreadOf } from "../route";
import "./chat.css";
import "./admin/admin.css";
import { Blank } from "./components/Blank";
import { ChatComposer } from "./components/ChatComposer";
import { ChatSidebar } from "./components/ChatSidebar";
import { agentState } from "./components/ChatSidebar";
import { ChatThread, DeleteMessageDialog, agentRefOf, authorNameOf, bodyOf } from "./components/ChatThread";
import { ChatGroupChannel } from "./components/ChatGroupChannel";
import { ChatGroupChannelOther } from "./components/ChatGroupChannelOther";
import { ConcludedBanner } from "./components/ChatEnded";
import type { ConcludedRead } from "./useConcluded";
import { ChannelModal, DirectModal, type DirectDone } from "./components/ChatForms";
import { GoneRecordLines, ListReadingBanner, ListRecordLines } from "./components/ChatAdmin";
import type { MenuAct, MenuAt } from "./components/ChatMenu";
import type { SideTab } from "./components/ChatSidePanel";
import { ChatSearchField, ChatSearchPane, type SearchContext } from "./components/ChatSearch";
import { NO_FILTERS, type AuthorChoice, type ConversationChoice, type SearchFilters, type SearchItem } from "./chatSearch";
import { adminPauseOf, adminWho, conversationAddresses, conversationName, crossNote, crossOff, dmKey, dmName, hasLink, liveReaders, onDay, ownDmWith, plain, type Address, type ChatAgent, type ChatApi, type ChatChannel, type ChatOverview, type DirectInfo, type GroupChannelInfo, type GroupChannelOther } from "./chatData";
import { useAddresses, useChatOverview, useConversation, useConvoThread, useGroupChannels, useLanding, useThread, selKey, type ConvoSel, type ReplySurface, type Selection } from "./useChat";
import { RespondError } from "./respondApi";
import { useReadPingMs } from "./readPing";
import { failReason } from "./useMyPeers";
import type { RespondMe, SessionView } from "./types";

type Confirm = "remove-link" | "delete-dm" | "clear" | "remove-channel";

const GENERAL: Selection = { kind: "channel", id: "general" };

/** A group channel is open (#1492). It is named by the id of its group, and has its own thread view like a conversation. */
type GchSel = { kind: "gch"; id: number };

/**
 * What the search pane is told of the reader (#1036): the conversations the Conversation filter offers and the authors the Author filter offers, by id, and the name each result's thread is
 * shown under. While an Admin reads as someone, the overview is that person's, so only the public channels, which are the same for everyone, are offered: search stays the Admin's own.
 */
function searchContext(o: ChatOverview, gchs: GroupChannelInfo[], others: GroupChannelOther[], sessions: Record<string, SessionView>, readAs: string | null): SearchContext {
  const own = readAs === null;
  const conversations: ConversationChoice[] = [];
  for (const c of o.channels) if (c.kind === "public" || own) conversations.push({ thread: c.thread, name: c.name, audience: c.kind === "public" ? "public" : "mygroup" });
  if (own) {
    for (const g of gchs) conversations.push({ thread: g.id, name: g.name, audience: "gchannel" });
    for (const c of o.conversations ?? []) conversations.push({ thread: c.thread, name: conversationName(c), audience: "conversation" });
    for (const d of o.directs) conversations.push({ thread: d.thread, name: dmName(d), audience: "direct" });
    // A group channel an Admin is not in can be picked by a named Admin only: its members must be told who searched.
    if (o.me.admin && o.me.person) for (const g of others) conversations.push({ thread: g.id, name: g.name, audience: "gchannel", other: { groupId: g.groupId, members: g.members } });
  }
  const authors = new Map<string, AuthorChoice>();
  if (own && o.me.person && typeof o.me.id === "number") authors.set(`person:${o.me.id}`, { kind: "person", id: o.me.id, name: o.me.name });
  if (own) for (const a of o.agents) authors.set(`agent:${a.sessionId}`, { kind: "agent", sessionId: a.sessionId, name: a.name });
  for (const s of Object.values(sessions)) {
    if (typeof s.ownerId === "number" && s.owner) authors.set(`person:${s.ownerId}`, { kind: "person", id: s.ownerId, name: s.owner });
    if (!authors.has(`agent:${s.id}`)) authors.set(`agent:${s.id}`, { kind: "agent", sessionId: s.id, name: s.name });
  }
  const nameOf = (thread: string): string | null => {
    const ch = o.channels.find((c) => c.thread === thread);
    if (ch && (ch.kind === "public" || own)) return ch.name;
    if (thread.startsWith("gch:")) return [...gchs, ...others].find((g) => g.id === thread)?.name ?? null;
    if (!own) return null;
    const cv = o.conversations?.find((c) => c.thread === thread);
    if (cv) return conversationName(cv);
    const d = o.directs.find((x) => x.thread === thread);
    return d ? dmName(d) : null;
  };
  return { conversations, authors: [...authors.values()], nameOf, readAs, secret: !o.me.person, as: o.me.name };
}

/** What an error of a send says: the server's own words for 429, 409 and 422, and what to do for the rest. */
function sendFailure(err: unknown): string {
  if (err instanceof RespondError && (err.status === 429 || err.status === 409 || err.status === 422)) return err.message;
  return `Could not send: ${plain(failReason(err))}. Nothing was sent. Try again.`;
}

interface ChatPageProps {
  me: RespondMe | null;
  peersOn: boolean;
  sessions: Record<string, SessionView>;
  rev: number;
  api: ChatApi;
  /** Moves with the date, not the 2 second tick: the page prints a time only as a time of day or a day's name (#1311). */
  now: number;
  /** What was concluded, read once by the console for the wall and this page (#1311). */
  concluded: ConcludedRead;
  openWith?: string | null;
  /** The conversation a memory's "Open the message" asks for (#1515), by thread, with the message's time and the place's name. */
  openThread?: string | null;
}

// Memoized so a commit of the console that changes nothing this page draws (the top bar's count, the tick) leaves it alone (#1311).
export const ChatPage = memo(function ChatPage(props: ChatPageProps) {
  const { me, peersOn } = props;
  let body: React.ReactNode;
  if (!peersOn) body = <Blank title="Orchestrator messaging is off">An Admin turns it on in Admin &gt; Settings &gt; Feature flags. Until then no orchestrator can message another, and Chat has nothing to show.</Blank>;
  else if (me === null) body = <div className="hint">Loading…</div>;
  else if (!me.signedIn) body = <Blank title="Sign in to use Chat">Chat shows your channels, your Direct Messages and your own agents, so it needs someone signed in. Use Sign in at the top right.</Blank>;
  else body = <ChatBody {...props} />;
  return (
    <main className="adminv" aria-label="Chat" id="podium-main">
      <div className="apage ch-fill">
        <div className="apage-in ch-page">
          <h1 className="vh">Chat</h1>
          {body}
        </div>
      </div>
    </main>
  );
});

function ChatBody(props: ChatPageProps) {
  const { api, sessions, rev } = props;
  // An Admin reads a person's conversations by choosing the person: the overview and the open thread are then that person's.
  const [readAs, setReadAs] = useState<string | null>(null);
  // The overview and the open thread answer one signal and land together, so the page is drawn once for the two (#1311).
  const landing = useLanding();
  const overview = useChatOverview(api, true, rev, readAs, landing);
  const o = overview.data;
  // The group channels the person is in (#1492): their own list, so none while an Admin reads as someone else. It reads again on the same signal as the overview.
  const gchs = useGroupChannels(api, readAs === null, rev, landing, overview.skew);
  const groupNow = gchs.readAt || Date.now();
  // The data on hand belongs to the person last read; until the chosen person's own list lands, none of it is drawn (#1051).
  const stale = !!o && overview.owner !== readAs;
  const ro = !!o && o.me.admin && readAs !== null && overview.owner === readAs;
  // A reading is hidden when its time has passed and a read has landed since, never on the clock alone (#1051).
  // A reading's end is judged by the server's clock at the last read that landed (the browser's before the first, or when the server sends none).
  const serverNow = overview.readAt || Date.now();
  // The records of a conversation that has since been deleted come once, and the server marks them seen; they stay while this page is open (#1051).
  const gone = overview.gone;
  const [picked, setPicked] = useState<((Selection & { fresh?: boolean }) | ConvoSel | GchSel) | null>(null);
  const [pane, setPane] = useState<"side" | "thread">("side");
  // `at` is where a sender's menu (a `t:` key, on an avatar in the thread) hangs; a row's own menu hangs under the row.
  const [menu, setMenu] = useState<{ key: string; at?: MenuAt } | null>(null);
  // A Mention asks the message box to write an address at the caret; each request has its own number (#1235).
  const [mention, setMention] = useState<{ n: number; text: string } | null>(null);
  // The members panel is closed when a conversation opens and is not remembered (#1236).
  const [members, setMembers] = useState(false);
  // Which tab of the right panel shows (#1036): Members when it opens with a conversation, Pinned from the strip's Show all.
  const [sideTab, setSideTab] = useState<SideTab>("members");
  // The thread that is open in the Thread tab (#1608): the id of its root message. There is one tab for every thread, so a second thread replaces it.
  const [openRoot, setOpenRoot] = useState<string | null>(null);
  const [threadFocus, setThreadFocus] = useState(0);
  const threadOpener = useRef<HTMLElement | null>(null);
  // A search hit that is a reply opens another conversation and its thread together; the reset a conversation's opening does (below) must not undo the thread, so it is asked for here until that commit has run.
  const wantRoot = useRef<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // /clear in a message to the person's own agent asks first (#1051); the question belongs to the open conversation.
  const [clearAsk, setClearAsk] = useState(false);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sendErr, setSendErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(0);
  const [busy, setBusy] = useState(false);
  // The New channel form (`edit` is the channel whose description it changes) and the New direct message form (#1035).
  const [form, setForm] = useState<{ kind: "channel"; edit: ChatChannel | null } | { kind: "dm"; person?: string; search?: string; addTo?: { id: string; members: string[] } } | null>(null);
  const formFrom = useRef<HTMLElement | null>(null);
  const formFallback = useRef<string | null>(null);
  // Counts the times a thread was opened; each one asks for the focus to move to its heading (see the effect below).
  const [focusAsk, setFocusAsk] = useState(0);
  const keepBtn = useRef<HTMLButtonElement>(null);
  // Editing and deleting a message of one's own (#1269): the one being edited with the server's refusal, the one whose delete is asked about,
  // and a request to put the focus back on a message when either ends (each has its own number).
  const [editing, setEditing] = useState<{ id: string; error: string | null; busy: boolean } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; error: string | null; busy: boolean } | null>(null);
  const [focusMsg, setFocusMsg] = useState<{ id: string; n: number } | null>(null);
  // Search (#1036): the field's text, what was searched for when Enter was pressed (and how many times), the filters, and whether the results are in the thread's place. Kept while a result's
  // conversation is open, so Enter in the field shows the results again. Never stored anywhere but here.
  const [searchText, setSearchText] = useState("");
  const [search, setSearch] = useState<{ query: string; run: number; open: boolean; focus: number }>({ query: "", run: 0, open: false, focus: 0 });
  const [filters, setFilters] = useState<SearchFilters>(NO_FILTERS);
  // A result chosen while an Admin read as someone: it opens once the Admin's own lists are back.
  const [openLater, setOpenLater] = useState<{ item: SearchItem; name: string } | null>(null);

  // The selected row, or General. A conversation that left the list (deleted, or every agent ended) falls back to General.
  let sel: Selection = picked && picked.kind !== "convo" && picked.kind !== "gch" ? picked : GENERAL;
  // A Direct Message that was concluded because an agent in it ended stays open with a banner that says so, until the person leaves it (#1283).
  const { concluded } = props;
  const endedHere = picked?.kind === "dm" && !picked.fresh ? (concluded.items.find((c) => c.thread === picked.key) ?? null) : null;
  if (o && picked?.kind === "dm" && !picked.fresh && !endedHere && !o.directs.some((d) => dmKey(d) === picked.key)) sel = GENERAL;
  // A channel an Admin removed leaves the list, and the page falls back to General.
  if (o && picked?.kind === "channel" && !o.channels.some((c) => c.id === picked.id)) sel = GENERAL;
  // A conversation of people and agents is open while the overview lists it; one left or deleted falls back to General (#1278).
  const cv: ConvoSel | null = picked?.kind === "convo" && o?.conversations?.some((c) => c.id === picked.id) ? picked : null;
  // A group channel is open while the list has it; one the person left, or that was archived, is gone from the list and the page falls back to General (#1492).
  const gcInfo = readAs === null && picked?.kind === "gch" ? (gchs.list.find((c) => c.groupId === picked.id) ?? null) : null;
  // A group channel the Admin is not a member of opens as the page that offers the read, after a warning (#1490).
  const gcOther = readAs === null && !gcInfo && picked?.kind === "gch" ? (gchs.others.find((c) => c.groupId === picked.id) ?? null) : null;
  const key = gcInfo ? `g:${gcInfo.groupId}` : gcOther ? `g:${gcOther.groupId}` : cv ? `v:${cv.id}` : selKey(sel)!;
  useEffect(() => {
    const root = wantRoot.current;
    setMembers(root !== null);
    setSideTab(root !== null ? "thread" : "members");
    setOpenRoot(root);
    setEditing(null);
    setDeleting(null);
  }, [key, readAs]);
  // Runs after the reset above in the same commit, so a request for a thread is spent by the commit that carries it.
  useEffect(() => {
    wantRoot.current = null;
  });
  // A conversation of people is not a channel: `sel` falls back to General while it is open, which must not leak into what is read or marked (#1346).
  const channel: ChatChannel | null = o && !cv && sel.kind === "channel" ? (o.channels.find((c) => c.id === sel.id) ?? null) : null;
  // A message to an agent not yet talked to has the agent's id as its key; once the server lists the conversation it is that row.
  const direct: DirectInfo | null = o && sel.kind === "dm" ? (o.directs.find((d) => dmKey(d) === sel.key) ?? (picked?.kind === "dm" && picked.fresh ? (ownDmWith(o.directs, sel.b) ?? null) : null)) : null;
  const rowKey = cv || gcInfo || gcOther ? key : direct ? `d:${dmKey(direct)}` : key;
  // An Admin with no person of their own, who has not chosen anything, has no thread open: the area says what to do (#1238).
  const idle = !!o && o.me.admin && !o.me.person && readAs === null && picked === null;
  // A concluded Direct Message is deleted: nothing is read for it, and what was shown of it goes (#1340).
  const channelThread = useThread(api, o && !stale && !idle && !cv && !gcInfo && !gcOther && !endedHere ? sel : null, rev, ro ? readAs : null, landing);
  // A conversation of people keeps its own route and read; the one thread draws it through the adapter (#1346).
  const convoRead = useConversation(api, o && !stale && cv ? cv.id : null, rev, landing);
  const convoThread = useConvoThread(convoRead);
  const thread = cv ? convoThread : channelThread;
  const convoListed = cv ? (o?.conversations?.find((c) => c.id === cv.id) ?? null) : null;
  const convoInfo = cv ? (convoRead.info ?? convoListed) : null;
  const addrs = useAddresses(api, sel.kind === "channel" && !idle ? sel.id : null);

  const refresh = useCallback(async () => {
    await Promise.all([overview.reload(), thread.reload(), gchs.reload()]);
  }, [overview, thread, gchs]);

  /** Opens the thread of a message in the right panel's one Thread tab (#1608, D22): from its menu, its reply count, or a pinned thread. A person opening it moves the focus to the reply box; a search result opening it (`fromSearch`) leaves the focus where the search put it. */
  const openThread = (id: string, fromSearch = false) => {
    // What opened it, so closing the panel can give the focus back: the menu's own opener, or what had the focus. A control inside the panel or a menu goes away with the view it was in.
    const had = document.activeElement;
    const from = menu?.at?.from ?? (had instanceof HTMLElement && !had.closest(".pn-panel, [role='menu']") ? had : null);
    if (from) threadOpener.current = from;
    setOpenRoot(id);
    setSideTab("thread");
    setMembers(true);
    setMenu(null);
    if (!fromSearch) setThreadFocus((n) => n + 1);
  };
  // The focus follows a thread being opened into the panel: to its reply box, or to the Thread tab when the box is off. The request is state, so it runs in the commit that carries the panel.
  useEffect(() => {
    if (threadFocus === 0) return;
    const box = document.querySelector<HTMLElement>("#ch-members [data-testid='chat-thread-replies'] textarea:not(:disabled)");
    (box ?? document.getElementById("ch-members-tab-thread"))?.focus();
  }, [threadFocus]);
  // When the panel closes, the focus goes back to the control that opened a thread if it is still there; otherwise the panel's own close keeps what it chose.
  const wasOpen = useRef(false);
  useEffect(() => {
    const was = wasOpen.current;
    wasOpen.current = members;
    if (!was || members) return;
    const from = threadOpener.current;
    threadOpener.current = null;
    const at = document.activeElement;
    if (from?.isConnected && (!at || at === document.body || at.getAttribute("aria-controls") === "ch-members")) from.focus();
  }, [members]);

  const select = (next: (Selection & { fresh?: boolean }) | ConvoSel | GchSel) => {
    setPicked(next);
    setSearch((s) => (s.open ? { ...s, open: false } : s));
    setPane("thread");
    setMenu(null);
    setConfirm(null);
    setClearAsk(false);
    setActionErr(null);
    setSendErr(null);
    setFocusAsk((n) => n + 1);
  };
  // The orchestrator page's "Chat with Agent" button opens #/chat?with=<id> (#1067): the person's own conversation with that agent, or one
  // ready to start when there is none. It applies once per address, so a later choice is never undone; an id Chat does not list leaves General.
  const opened = useRef<string | null>(null);
  const want = props.openWith ?? null;
  useEffect(() => {
    if (want === null) opened.current = null; // leaving the address forgets it, so the same button opens the chat again later
    if (!o || stale || want === null || opened.current === want) return;
    opened.current = want;
    const a = o.agents.find((x) => x.sessionId === want);
    if (!a) return;
    const existing = ownDmWith(o.directs, a.sessionId);
    select(existing ? { kind: "dm", a: existing.a.sessionId, b: existing.b.sessionId, key: dmKey(existing) } : { kind: "dm", a: "me", b: a.sessionId, key: a.sessionId, fresh: true });
  }, [o, stale, want]);
  // The request is state, so this runs only in the commit that carries the open (the thread's screen showing at 400 px). A ref read by an
  // effect of every render could be spent by an earlier commit's effects that ran late, on a heading still hidden, and the open then found it spent.
  useEffect(() => {
    if (focusAsk > 0) document.getElementById("th-h")?.focus();
  }, [focusAsk]);
  useEffect(() => {
    if (confirm) keepBtn.current?.focus();
  }, [confirm]);

  // Read up to the newest message when a thread with something new is open.
  const marked = useRef<string | null>(null);
  const unread = channel ? channel.unread + channel.mentions : direct ? direct.unread + direct.mentions : convoListed ? convoListed.unread + convoListed.mentions : 0;
  const newest = thread.messages[thread.messages.length - 1]?.id ?? null;
  const name = channel?.thread ?? direct?.thread ?? (cv ? `convo:${cv.id}` : null);
  useEffect(() => {
    if (ro || !o?.me.person || !thread.loaded || !name || !newest || unread === 0) return;
    const mark = `${name}|${newest}|${unread}`;
    if (marked.current === mark) return;
    marked.current = mark;
    void api.markRead(name, newest).catch(() => {});
  }, [api, ro, o?.me.person, thread.loaded, name, newest, unread]);

  // A conversation that is gone for this viewer (left, deleted, or never theirs) takes the page back to the list.
  const convoGone = cv !== null && thread.loaded && thread.error?.status === 404;
  useEffect(() => {
    if (!convoGone) return;
    setPicked(null);
    setPane("side");
  }, [convoGone]);

  // An Admin's open thread says every 15 seconds that it is still being read, so its people keep seeing it. It stops with the thread, and
  // while the tab is hidden. A ping that fails shows nothing: the next one tries again.
  const reading = ro && thread.loaded && !thread.error && readAs !== null && (cv !== null || !(sel.kind === "channel" && sel.id !== "group"));
  const selId = cv ? `v:${cv.id}` : sel.kind === "channel" ? sel.id : `${sel.a}|${sel.b}`;
  const every = useReadPingMs();
  useEffect(() => {
    if (!reading || !readAs) return;
    const ping = () => {
      if (document.visibilityState === "hidden") return;
      const sent = cv ? api.readingConversation(cv.id) : sel.kind === "channel" ? api.readingChannel(sel.id, readAs) : api.readingDm(sel.a, sel.b, readAs);
      sent.catch(() => {});
    };
    const timer = setInterval(ping, every);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
    // The thread is named by selId; `sel` itself is a new object on every render.
  }, [api, reading, readAs, selId, every]);

  /**
   * Opens a search result's conversation (#1036), by its thread, from the reader's own lists. The thread opens at its newest messages: Chat has no way yet to move to one message, so the page
   * says so and says when the message was written. A thread the lists no longer hold (left, deleted, archived) is said in words.
   */
  const openResult = (item: { thread: string; at: number; id?: string; threadOf?: string | null }, name: string): boolean => {
    if (!o) return false;
    const t = item.thread;
    const gid = t.startsWith("gch:") ? Number(t.slice("gch:".length)) : Number.NaN;
    const ch = o.channels.find((c) => c.thread === t);
    const d = t.startsWith("dm:") ? o.directs.find((x) => dmKey(x) === t) : undefined;
    const cid = t.startsWith("convo:") ? t.slice("convo:".length) : null;
    if (ch) select({ kind: "channel", id: ch.id });
    else if (Number.isSafeInteger(gid) && [...gchs.list, ...gchs.others].some((g) => g.groupId === gid)) select({ kind: "gch", id: gid });
    else if (cid !== null && o.conversations?.some((c) => c.id === cid)) select({ kind: "convo", id: cid });
    else if (d) select({ kind: "dm", a: d.a.sessionId, b: d.b.sessionId, key: dmKey(d) });
    else {
      setSaid(`${name.charAt(0).toUpperCase()}${name.slice(1)} is no longer in your list, so it cannot be opened.`);
      return true;
    }
    // A hit that is a reply opens its root's thread (#1608): there is no jump to it, so the thread is the place to read it.
    if (item.threadOf) {
      wantRoot.current = item.threadOf;
      openThread(item.threadOf, true);
      setSaid(`Opened the thread in ${name}. The reply you chose was written ${onDay(item.at)}.`);
      return true;
    }
    setSaid(`Opened ${name} at its newest messages. The message you chose was written ${onDay(item.at)}; scroll up to it if it is not in view.`);
    return true;
  };
  useEffect(() => {
    if (!openLater || !o || stale || readAs !== null) return;
    if (openResult(openLater.item, openLater.name)) setOpenLater(null);
    // Waits for the Admin's own overview to land after Stop reading.
  }, [openLater, o, stale, readAs]);
  // A memory's "Open the message" opens #/chat?thread=...&at=... (#1515): its conversation, as a search result opens, once per address, from the person's own lists.
  const threadKey = props.openThread ?? null;
  const wantThread = chatThreadOf(threadKey);
  const threadOpened = useRef<string | null>(null);
  useEffect(() => {
    if (threadKey === null) threadOpened.current = null;
    if (!wantThread || !o || stale || readAs !== null || threadOpened.current === threadKey) return;
    threadOpened.current = threadKey;
    openResult(wantThread, wantThread.name);
  }, [o, stale, readAs, threadKey]);

  const closeMenu = (restore: boolean) => {
    const k = menu?.key;
    const from = menu?.at?.from;
    setMenu(null);
    // A sender's menu gives the focus back to the message it opened from.
    if (restore && from) setTimeout(() => from.focus(), 0);
    else if (restore && k) setTimeout(() => [...document.querySelectorAll<HTMLElement>("[data-more]")].find((b) => b.dataset.more === k)?.focus(), 0);
  };
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.(".ch-menu, .ch-more, .ch-mem .ch-av-btn")) setMenu(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [menu]);

  if (!o || stale) {
    return overview.loadError ? (
      <div className="errbox" role="alert">
        Could not load Chat: {overview.loadError}. It reads again when something changes.{" "}
        <button type="button" className="btn sm" onClick={() => void overview.reload()}>
          Try again
        </button>
        {readAs !== null && (
          <>
            {" "}
            <button type="button" className="btn sm" onClick={() => {
                setReadAs(null);
                setPicked(null);
              }}>
              Back to your own conversations
            </button>
          </>
        )}
      </div>
    ) : (
      <div className="hint">Loading…</div>
    );
  }

  const own = (c: ChatChannel): boolean => ro && c.id === "group";
  const startAgent = (a: ChatAgent) => {
    const existing = ownDmWith(o.directs, a.sessionId);
    if (existing) return select({ kind: "dm", a: existing.a.sessionId, b: existing.b.sessionId, key: dmKey(existing) });
    select({ kind: "dm", a: "me", b: a.sessionId, key: a.sessionId, fresh: true });
  };
  const chooseReader = (name: string | null) => {
    setReadAs(name);
    setPicked(null);
    setSearch((s) => (s.open ? { ...s, open: false } : s));
    setMenu(null);
    setConfirm(null);
    setClearAsk(false);
    setActionErr(null);
    setPane("side");
    setSaid(name ? `Reading ${name}'s conversations as an Admin. Read only.` : "Back to your own conversations.");
    if (!name) setTimeout(() => document.getElementById("read-as")?.focus(), 0);
  };
  const openDm = (d: DirectInfo) => select({ kind: "dm", a: d.a.sessionId, b: d.b.sessionId, key: dmKey(d) });

  // ---- Search (#1036) ------------------------------------------------------------------------------------------------------------
  /** Enter in the field: the results take the thread's place (at 400 px, the screen), and the focus goes to their heading. */
  const runSearch = () => {
    setSearch((s) => ({ query: searchText.trim(), run: s.run + 1, open: true, focus: s.focus + 1 }));
    setMembers(false);
    setMenu(null);
    setPane("thread");
  };
  const clearSearch = () => {
    setSearch((s) => ({ query: "", run: s.run, open: false, focus: s.focus }));
    setSearchText("");
    setFilters(NO_FILTERS);
    setPane("side");
    setSaid("Search cleared.");
    setTimeout(() => document.getElementById("chat-search")?.focus(), 0);
  };
  const openHit = (item: SearchItem, name: string) => {
    if (readAs !== null) {
      // Search is the Admin's own: their own lists come back first, then the result opens.
      chooseReader(null);
      setOpenLater({ item, name });
      return;
    }
    openResult(item, name);
  };
  const searchCtx = searchContext(o, readAs === null ? gchs.list : [], readAs === null ? gchs.others : [], sessions, ro ? readAs : null);
  /** Leaves a conversation of people (#1345): from its header or from its row's menu. The page says so, or says why not, and goes back to the list. */
  const leaveConvo = (id: string) =>
    void act(
      async () => {
        await api.leaveConversation(id);
        if (picked?.kind === "convo" && picked.id === id) {
          setPicked(null);
          setPane("side");
        }
      },
      "You left the conversation.",
      (w) => `Could not leave: ${w}. You are still in it. Try again.`,
    );

  /** Runs one action of a menu and reads again. A refusal is said in words, with what to try. */
  const act = async (run: () => Promise<unknown>, ok: string, failed: (why: string) => string) => {
    setBusy(true);
    setActionErr(null);
    try {
      await run();
      setSaid(ok);
    } catch (err) {
      setActionErr(failed(plain(failReason(err))));
    }
    await refresh();
    setBusy(false);
  };

  /** Opens a form; the focus goes back to what opened it, or to the row's "..." when that is gone, on closing. */
  const openForm = (next: NonNullable<typeof form>, fallback?: string, back?: HTMLElement | null) => {
    const from = back ?? (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    formFrom.current = from;
    formFallback.current = fallback ?? null;
    setMenu(null);
    setForm(next);
  };
  /** `restore` is false once a thread was opened, which takes the focus to its heading itself. */
  const closeForm = (restore = true) => {
    setForm(null);
    if (!restore) return;
    const from = formFrom.current;
    const fb = formFallback.current;
    setTimeout(() => {
      if (from?.isConnected) from.focus();
      else if (fb) [...document.querySelectorAll<HTMLElement>("[data-more]")].find((b) => b.dataset.more === fb)?.focus();
    }, 0);
  };

  /** Writes `@<typed> ` in the channel's message box: the address the channel's own list gives for this person or agent (no new route). */
  const mentionIt = async (person: boolean, id: string) => {
    if (sel.kind !== "channel") return;
    try {
      const { addresses } = await api.addresses(sel.id);
      const hit = addresses.find((x) => !x.disabled && (person ? x.role === "person" && x.typed.toLowerCase().startsWith(`${id.toLowerCase()}@`) : x.sessionId === id));
      if (!hit) return setActionErr(`Could not find an address for ${id} in this channel. Nothing was written.`);
      setActionErr(null);
      setMention((m) => ({ n: (m?.n ?? 0) + 1, text: `@${hit.typed}` }));
    } catch (err) {
      setActionErr(`Could not read who can be mentioned: ${plain(failReason(err))}. Nothing was written. Try again.`);
    }
  };

  // ---- One's own messages (#1269) -----------------------------------------------------------------------------------------------
  const refocus = (id: string) => setFocusMsg((f) => ({ id, n: (f?.n ?? 0) + 1 }));
  /** A refusal in the server's own words (they say what to do), or what failed and that nothing changed. */
  const changeFail = (err: unknown, what: string, stays: string): string => (err instanceof RespondError && err.status < 500 ? err.message : `Could not ${what}: ${plain(failReason(err))}. ${stays} Try again.`);
  const startEdit = (id: string) => {
    setMenu(null);
    setDeleting(null);
    setEditing({ id, error: null, busy: false });
  };
  const cancelEdit = (id: string) => {
    setEditing(null);
    refocus(id);
  };
  const saveEdit = async (id: string, text: string) => {
    const m = thread.messages.find((x) => x.id === id);
    if (!m) return setEditing(null);
    const was = bodyOf(m).text;
    // Nothing changed: the box closes and nothing is sent.
    if (text.trim() === was.trim()) return cancelEdit(id);
    setEditing({ id, error: null, busy: true });
    try {
      const r = cv ? await api.editConversationMessage(cv.id, id, text.trim()) : sel.kind === "channel" ? await api.editChannelMessage(sel.id, id, text.trim()) : await api.editDmMessage(sel.a, sel.b, id, text.trim());
      thread.patch(r.message);
      setEditing(null);
      refocus(id);
    } catch (err) {
      setEditing({ id, error: changeFail(err, "save", "Your message is unchanged."), busy: false });
    }
  };
  const askDelete = (id: string) => {
    setMenu(null);
    setEditing(null);
    setDeleting({ id, error: null, busy: false });
  };
  const cancelDelete = () => {
    const id = deleting?.id;
    setDeleting(null);
    if (id) refocus(id);
  };
  const doDelete = async () => {
    if (!deleting) return;
    const { id } = deleting;
    setDeleting({ id, error: null, busy: true });
    try {
      const r = cv ? await api.deleteConversationMessage(cv.id, id) : sel.kind === "channel" ? await api.deleteChannelMessage(sel.id, id) : await api.deleteDmMessage(sel.a, sel.b, id);
      thread.patch(r.message);
      setDeleting(null);
      refocus(id);
    } catch (err) {
      setDeleting({ id, error: changeFail(err, "delete", "Your message is still there."), busy: false });
    }
  };
  /** Who loses a deleted message: everyone in a channel, and in a Direct Message the person and the agents it went to. */
  const lostBy = (m: (typeof thread.messages)[number]): string => {
    if (m.convo) return `It will be deleted for everyone in ${convoInfo ? conversationName(convoInfo) : "this conversation"}.`;
    if (m.channel) return `It will be deleted for everyone in ${channel?.kind === "public" && channel.id !== "general" ? `#${channel.name}` : (channel?.name ?? "this channel")}, and the agents there will not see it.`;
    const names = [...new Set(m.direct!.to.map((x) => x.name))];
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? "the other party");
    return `It will be deleted for you and for ${list}, and ${names.length > 1 ? "each" : (names[0] ?? "they")} will not see it.`;
  };
  const deletingMsg = deleting ? (thread.messages.find((x) => x.id === deleting.id) ?? null) : null;

  const pick = (menuKey: string, a: MenuAct) => {
    // One of your own messages: Edit message or Delete message.
    if (menuKey.startsWith("m:")) {
      const id = menuKey.slice(2);
      if (a === "delete-message") askDelete(id);
      else startEdit(id);
      return;
    }
    const [kind, ...rest] = (menuKey.startsWith("t:") ? menuKey.slice(2) : menuKey).split(":");
    const from = menu?.at?.from;
    setMenu(null);
    const id = rest.join(":");
    if (a === "mention" && (kind === "p" || kind === "mp" || kind === "a" || kind === "h")) {
      void mentionIt(kind === "p" || kind === "mp", id);
      return;
    }
    if (kind === "p" || kind === "mp") {
      // From a sender's avatar the focus returns to its message; from a row, to the row's "...".
      if (a === "message") openForm({ kind: "dm", person: id }, `p:${id}`, from);
      return;
    }
    if (kind === "a" || kind === "h") {
      const agent = o.agents.find((x) => x.sessionId === id);
      if (a !== "message") return;
      const writer = thread.messages.find((m) => (m.convo ? m.convoRef === id : agentRefOf(m, false) === id));
      const named = writer ? authorNameOf(writer) : id;
      // An agent this person does not own (another's orchestrator that wrote in a channel) is found in New direct message by its name instead.
      if (agent) startAgent(agent);
      else openForm({ kind: "dm", search: named }, `h:${id}`, from);
      return;
    }
    if (kind === "c") {
      const c = o.channels.find((x) => x.id === id);
      if (!c) return;
      if (a === "clear") {
        select({ kind: "channel", id: c.id });
        setConfirm("clear");
      } else if (a === "pause") void act(() => (own(c) ? api.pause(c.id, !(c.paused && !c.pausedForEveryone), false, readAs) : api.pause(c.id, !(c.paused && !c.pausedForEveryone))), c.paused && !c.pausedForEveryone ? "Resumed." : "Paused.", (w) => `Could not ${c.paused ? "resume" : "pause"} ${c.name}: ${w}. Nothing changed. Try again.`);
      else if (a === "pause-all") void act(() => api.pause(c.id, !c.pausedForEveryone, true), c.pausedForEveryone ? `${c.name} resumed.` : `${c.name} is paused for everyone.`, (w) => `Could not change ${c.name}: ${w}. Nothing changed. Try again.`);
      else if (a === "edit") openForm({ kind: "channel", edit: c }, `c:${c.id}`);
      else if (a === "remove-channel") {
        select({ kind: "channel", id: c.id });
        setConfirm("remove-channel");
      }
      else if (a === "disconnect") void act(() => (own(c) ? api.disconnect(c.id, !c.disconnected, readAs) : api.disconnect(c.id, !c.disconnected)), c.disconnected ? "Your agents are reconnected." : "Your agents are disconnected.", (w) => `Could not ${c.disconnected ? "reconnect" : "disconnect"} your agents: ${w}. Nothing changed. Try again.`);
      return;
    }
    if (kind === "v") {
      if (a === "leave") leaveConvo(id);
      return;
    }
    if (kind === "g") {
      // A group channel's row menu stops the person's own agents in it (#1492); nobody clears a group channel.
      const g = gchs.list.find((x) => String(x.groupId) === id);
      if (!g) return;
      const paused = g.paused && !g.pausedForEveryone;
      if (a === "pause") void act(() => api.pauseGroupChannel(g.groupId, !paused), paused ? "Resumed." : "Paused.", (w) => `Could not ${paused ? "resume" : "pause"} ${g.name}: ${w}. Nothing changed. Try again.`);
      else if (a === "disconnect") void act(() => api.disconnectGroupChannel(g.groupId, !g.disconnected), g.disconnected ? "Your agents are reconnected." : "Your agents are disconnected.", (w) => `Could not ${g.disconnected ? "reconnect" : "disconnect"} your agents: ${w}. Nothing changed. Try again.`);
      return;
    }
    const d = o.directs.find((x) => dmKey(x) === id);
    if (!d) return;
    if (ro) {
      // An Admin pauses or resumes any link through Chat's own route, by the conversation's two ids. Nothing else is an Admin's.
      if (a !== "pause-link") return;
      const paused = d.cross ? d.cross.link === "paused" : d.state === "paused" || d.paused;
      openDm(d);
      void act(() => api.link(d.a.sessionId, d.b.sessionId, paused ? "resume" : "pause"), paused ? "Link resumed." : "Link paused.", (w) => `Could not ${paused ? "resume" : "pause"} the link: ${w}. The link is still ${paused ? "paused" : "active"}. Try again.`);
      return;
    }
    if (d.cross) {
      // Across owners the link is between a person and an agent, so it is changed through Chat's own route, by the conversation's two ids.
      openDm(d);
      const c = d.cross;
      if (a === "pause-link") {
        const paused = c.link === "paused";
        void act(() => api.link(d.a.sessionId, d.b.sessionId, paused ? "resume" : "pause"), paused ? "Link resumed." : "Link paused.", (w) => `Could not ${paused ? "resume" : "pause"} the link: ${w}. The link is still ${paused ? "paused" : "active"}. Try again.`);
      } else if (a === "allow-link") {
        void act(() => api.link(d.a.sessionId, d.b.sessionId, "allow"), `Link opened. ${c.person} can message the agent again.`, (w) => `Could not open the link again: ${w}. Nothing changed. Try again.`);
      } else if (a === "remove-link") setConfirm("remove-link");
      else if (a === "delete-dm") setConfirm("delete-dm");
      return;
    }
    if (a === "pause-link") {
      const paused = d.state === "paused" || d.paused;
      openDm(d);
      void act(() => api.pauseLink(d.a.reporterKey, d.b.reporterKey, !paused), paused ? "Link resumed." : "Link paused.", (w) => `Could not ${paused ? "resume" : "pause"} the link: ${w}. The link is still ${paused ? "paused" : "active"}. Try again.`);
    } else if (a === "remove-link") {
      openDm(d);
      setConfirm("remove-link");
    } else if (a === "delete-dm") {
      openDm(d);
      setConfirm("delete-dm");
    }
  };

  const keep = () => {
    setConfirm(null);
    const k = rowKey;
    setTimeout(() => [...document.querySelectorAll<HTMLElement>("[data-more]")].find((b) => b.dataset.more === k)?.focus(), 0);
  };

  const confirmBox = () => {
    if (!confirm) return null;
    if (confirm === "remove-link" && direct?.cross) {
      const c = direct.cross;
      const agent = [direct.a, direct.b].find((x) => x.kind === "agent")!;
      return (
        <div className="confirm" role="alertdialog" aria-label="Remove link" data-testid="chat-confirm">
          Remove the link between {c.person} and {agent.name}? {c.person} can no longer message it, a message still waiting is dropped, and only {c.owner} can open it again.
          <button type="button" className="btn sm" ref={keepBtn} onClick={keep}>
            Keep it
          </button>
          <button type="button" className="btn sm dng" disabled={busy} onClick={() => {
            setConfirm(null);
            void act(() => api.link(direct.a.sessionId, direct.b.sessionId, "remove"), "Link removed. The conversation stays until you delete it or it expires.", (w) => `Could not remove the link: ${w}. Nothing changed. Try again.`);
          }}>
            Remove link
          </button>
        </div>
      );
    }
    if (confirm === "remove-link" && direct) {
      const [x, y] = [direct.a, direct.b];
      return (
        <div className="confirm" role="alertdialog" aria-label="Remove link" data-testid="chat-confirm">
          Remove the link between {x.name} and {y.name}? Both directions lose every right, a message still waiting is dropped, and this conversation stays here until it expires.
          <button type="button" className="btn sm" ref={keepBtn} onClick={keep}>
            Keep it
          </button>
          <button type="button" className="btn sm dng" disabled={busy} onClick={() => {
            setConfirm(null);
            void act(() => api.removeLink(x.reporterKey, y.reporterKey), "Link removed. The conversation stays until you delete it or it expires.", (w) => `Could not remove the link: ${w}. Nothing changed. Try again.`);
          }}>
            Remove link
          </button>
        </div>
      );
    }
    if (confirm === "delete-dm" && direct) {
      return (
        <div className="confirm" role="alertdialog" aria-label="Delete conversation" data-testid="chat-confirm">
          Delete the conversation {dmName(direct)}? Its {direct.messages} messages are removed for you and an Admin, and it leaves your list. Deleting does not remove the link: if the link is still active, a new message starts a new conversation.
          <button type="button" className="btn sm" ref={keepBtn} onClick={keep}>
            Keep it
          </button>
          <button type="button" className="btn sm dng" disabled={busy} onClick={() => {
            setConfirm(null);
            const at = direct;
            void act(
              async () => {
                await api.deleteDm(at.a.sessionId, at.b.sessionId);
                setPicked(GENERAL);
              },
              "Conversation deleted.",
              (w) => `Could not delete the conversation: ${w}. Nothing changed. Try again.`,
            );
          }}>
            Delete conversation
          </button>
        </div>
      );
    }
    if (confirm === "remove-channel" && channel) {
      return (
        <div className="confirm" role="alertdialog" aria-label="Remove channel" data-testid="chat-confirm">
          Remove the channel {channel.name}? Its {channel.messages} messages are removed for everyone, and it cannot be recovered.{channel.openedBy ? ` ${channel.openedBy} is told that an Admin removed it.` : ""}
          <button type="button" className="btn sm" ref={keepBtn} onClick={keep}>
            Keep it
          </button>
          <button type="button" className="btn sm dng" disabled={busy} onClick={() => {
            setConfirm(null);
            const at = channel;
            void act(
              async () => {
                await api.removeChannel(at.id);
                setPicked(GENERAL);
              },
              "Channel removed.",
              (w) => `Could not remove the channel: ${w}. Nothing changed. Try again.`,
            );
          }}>
            Remove channel
          </button>
        </div>
      );
    }
    if (confirm === "clear" && channel) {
      return (
        <div className="confirm" role="alertdialog" aria-label="Remove all messages" data-testid="chat-confirm">
          Remove all {channel.messages} messages in {channel.name}? {channel.kind === "public" ? "Everyone loses the history, and it cannot be recovered." : "The history is deleted, and it cannot be recovered."} Pinned messages stay until they are unpinned.
          <button type="button" className="btn sm" ref={keepBtn} onClick={keep}>
            Keep them
          </button>
          <button type="button" className="btn sm dng" disabled={busy} onClick={() => {
            setConfirm(null);
            void act(() => (own(channel) ? api.clear(channel.id, readAs) : api.clear(channel.id)), "All messages removed but the pinned ones.", (w) => `Could not remove the messages: ${w}. Nothing changed. Try again.`);
          }}>
            Remove all messages
          </button>
        </div>
      );
    }
    return null;
  };

  // ---- The box -----------------------------------------------------------------------------------------------------------
  const head = thread.head;
  const ended = head?.ended ?? direct?.ended ?? [];
  const parties = direct ? [direct.a, direct.b] : head?.a && head.b ? [head.a, head.b] : [];
  const agentParties = parties.filter((x) => x.kind === "agent");
  const dmPaused = direct ? direct.state === "paused" || direct.paused : (head?.paused ?? false);
  const cross = (direct?.cross ?? head?.cross) || null;
  const dmRemoved = !!direct && hasLink(direct) && !direct.canSend.aToB && !direct.canSend.bToA && direct.state === "active";
  let off: string | null = null;
  let offWord: string | null = null;
  const stop = (word: string, why: string) => {
    off = why;
    offWord = word;
  };
  const heldBy = channel ? (channel.id === "group" && channel.paused ? adminPauseOf({ paused: true, pausedByAdmin: channel.pausedByAdmin }) : null) : adminPauseOf({ ...(direct ?? {}), paused: dmPaused, pausedBy: head?.pausedBy ?? direct?.pausedBy, pausedByAdmin: head?.pausedByAdmin ?? direct?.pausedByAdmin, cross });
  const heldWords = heldBy ? `Paused by ${adminWho(heldBy.name)}: messages are held. Only an Admin can resume it.` : null;
  if (channel) {
    if (channel.disconnected) stop("Disconnected", "Your agents are disconnected from this channel. Reconnect them from its menu to send.");
    else if (channel.pausedForEveryone) stop("Paused", "Paused for everyone by an Admin: messages are held until it resumes.");
    else if (heldWords) stop("Paused", heldWords);
    else if (channel.paused) stop("Paused", "Paused: messages are held. Resume from the menu to send.");
  } else if (sel.kind === "dm") {
    const across = cross ? crossOff(cross) : null;
    if (!o.me.person) stop("Read only", "Only the person who owns a conversation can add to it.");
    else if (across) stop(across.word, across.why);
    else if (dmRemoved) stop("Link removed", "This link was removed, so nothing can be sent. Delete the conversation to clear it from the list.");
    else if (heldWords) stop("Paused", heldWords);
    else if (dmPaused) stop("Paused", "Paused: messages are held. Resume from the menu to send.");
    else if (agentParties.length > 0 && ended.length >= agentParties.length) stop("Ended", `${ended.join(" and ")} ${ended.length > 1 ? "have" : "has"} ended, so it will not receive this.`);
  }
  const roThread = ro && (cv !== null || !(sel.kind === "channel" && sel.id !== "group"));
  // An Admin reading a person's thread has the message box in view, off, so it is plain that nothing can be sent (mockup/podium-chat-redesign.html).
  if (roThread) {
    off = `You are reading as an Admin, so nothing can be sent here.${heldBy ? " The link is paused; you can resume it from its menu." : ""}`;
    offWord = "An Admin cannot send here";
  }
  // A conversation of people: an Admin reads it and cannot send, and only a person in it can write (#1278).
  if (cv) {
    off = ro ? "You are reading as an Admin, so nothing can be sent here." : !o.me.person ? "Only a person in a conversation can write in it." : null;
    offWord = ro ? "An Admin cannot send here" : "Read only";
  }
  const draft = drafts[key] ?? "";
  // `/clear` and `/compact` are commands only in a message to the person's own agent: one agent and the person, no other person.
  const ownAgent = sel.kind === "dm" && !ro && o.me.person && !cross && parties.length === 2 && agentParties.length === 1 ? agentParties[0]! : null;
  const onSend = async (override?: string) => {
    const text = (override ?? draft).trim();
    if (!text) return;
    setSending(true);
    setSendErr(null);
    try {
      if (cv) {
        const r = await api.sendConversation(cv.id, text);
        if (r.skipped.length) setSendErr(`Sent, but ${r.skipped.join(" ")}`);
      } else if (sel.kind === "channel") {
        const r = await api.post(sel.id, text);
        if (r.warnings.length) setSendErr(`Posted, but ${r.warnings.join(" ")}`);
      } else {
        const r = await api.sendDm(sel.a, sel.b, text);
        const bad = [...r.errors.map((e) => `${e.name}: ${e.error}`), ...r.skipped.map((s) => s.why)];
        if (bad.length) setSendErr(`Sent, but ${bad.join(" ")}`);
      }
      if (override === undefined) setDrafts((cur) => ({ ...cur, [key]: "" }));
      else setDrafts((cur) => (cur[key] === override ? { ...cur, [key]: "" } : cur));
      setSent((n) => n + 1);
      setSaid("Message sent.");
      await refresh();
    } catch (err) {
      setSendErr(cv ? changeFail(err, "send", "Nothing was sent.") : sendFailure(err));
    }
    setSending(false);
  };

  // The Thread tab (#1608): where the replies of the open root are read from, and how one is written. A reply goes through the same route as a message of this conversation, with `threadOf`.
  const repliesSurface: ReplySurface | null = endedHere || idle ? null : cv ? { kind: "convo", id: cv.id } : sel.kind === "channel" ? { kind: "channel", id: sel.id, owner: ro ? readAs : null } : { kind: "dm", a: sel.a, b: sel.b };
  const sendReply = async (text: string, root: string): Promise<string | null> => {
    if (cv) {
      const r = await api.sendConversation(cv.id, text, root);
      return r.skipped.length ? `Sent, but ${r.skipped.join(" ")}` : null;
    }
    if (sel.kind === "channel") {
      const r = await api.post(sel.id, text, root);
      return r.warnings.length ? `Posted, but ${r.warnings.join(" ")}` : null;
    }
    const r = await api.sendDm(sel.a, sel.b, text, root);
    const bad = [...r.errors.map((e) => `${e.name}: ${e.error}`), ...r.skipped.map((s) => s.why)];
    return bad.length ? `Sent, but ${bad.join(" ")}` : null;
  };

  const label = convoInfo ? `Message ${conversationName(convoInfo)}` : channel ? `Message ${channel.name}` : agentParties.length === 1 ? `Message ${agentParties[0]!.name}` : "Add to this conversation";
  const waitNote = cross ? crossNote(cross) : null;
  const note = convoInfo
    ? convoInfo.hasAgent
      ? "Each agent in it is handed this when its turn ends. Secrets are replaced before a message leaves this machine."
      : "Secrets are replaced before a message leaves this machine."
    : waitNote ??
    (sel.kind === "dm" ? (ended.length ? `${ended.join(" and ")} ${ended.length > 1 ? "have" : "has"} ended and will not receive this. ` : "") + "It reaches each agent when its current turn ends, and says Waiting until then. Secrets are replaced before it leaves this machine. " : "Secrets are replaced before a message leaves this machine. ").trimEnd();
  const stateOf = (a: Address) => {
    // In a conversation an agent is one the person added, so it is shown as live unless the address is off.
    if (cv) return a.sessionId && !a.disabled ? agentState(sessions, a.sessionId, null, true) : null;
    const agent = o.agents.find((x) => x.sessionId === a.sessionId);
    return a.sessionId ? agentState(sessions, a.sessionId, agent?.status ?? null, agent !== undefined) : null;
  };

  const familyOf = (a: Address) => (a.sessionId ? sessions[a.sessionId]?.modelFamily : undefined);

  const alert = (
    <>
      {confirmBox()}
      {actionErr && (
        <div className="errbox" role="alert" data-testid="chat-action-error">
          {actionErr}
        </div>
      )}
    </>
  );

  return (
    <section className="asec ch-asec" aria-label="Chat">
      {overview.loadError && (
        <div className="errbox" role="alert">
          Could not read Chat again: {overview.loadError}. What is shown may be out of date. It reads again when something changes.
        </div>
      )}
      {gchs.error && (
        <div className="errbox" role="alert" data-testid="chat-group-error">
          Could not read your group channels: {gchs.error}. What is listed may be out of date. It reads again when something changes.
        </div>
      )}
      {!ro && <ListReadingBanner readers={liveReaders(o.listReading, serverNow)} />}
      {!ro && <GoneRecordLines reads={gone} />}
      {!ro && endedHere && <ConcludedBanner agent={endedHere.agent} cleared={endedHere.cleared === true} undelivered={endedHere.undelivered} onBack={() => { setPicked(null); setPane("side"); }} />}
      <div className={`ch-split${members ? " mem-open" : ""}`} data-pane={pane} data-testid="chat-split">
        <ChatSidebar
          overview={o}
          sessions={sessions}
          search={<ChatSearchField value={searchText} onChange={setSearchText} onSearch={runSearch} />}
          selected={idle || search.open ? null : rowKey}
          menu={menu?.key ?? null}
          onMenu={(k) => setMenu(k ? { key: k } : null)}
          onClose={closeMenu}
          onPick={pick}
          onChannel={(id) => select({ kind: "channel", id })}
          onNewChannel={() => openForm({ kind: "channel", edit: null })}
          onNewDm={() => openForm({ kind: "dm" })}
          onPerson={(name) => openForm({ kind: "dm", person: name }, `p:${name}`)}
          onDm={openDm}
          onConvo={(id) => select({ kind: "convo", id })}
          groupChannels={readAs === null ? gchs.list : []}
          otherGroupChannels={readAs === null ? gchs.others : []}
          onGroupChannel={(id) => select({ kind: "gch", id })}
          onAgent={startAgent}
          readAs={ro ? readAs : null}
          mention={sel.kind === "channel"}
          picked={readAs}
          onReadAs={chooseReader}
          serverNow={serverNow}
          groupNow={groupNow}
        />
        {search.open ? (
          <ChatSearchPane
            api={api}
            query={search.query}
            run={search.run}
            filters={filters}
            onFilters={setFilters}
            ctx={searchCtx}
            rev={rev}
            onOpen={openHit}
            onClear={clearSearch}
            onBack={() => setPane("side")}
            onSaid={setSaid}
            focus={search.focus}
          />
        ) : idle ? (
          <section className="ch-thread" aria-label="Chat" data-testid="chat-idle">
            <div className="ch-blank">
              <p>Choose General or a channel to read it.</p>
              <p>To read a person&apos;s conversations, choose a person under Read as an Admin.</p>
            </div>
          </section>
        ) : gcInfo ? (
          <ChatGroupChannel
            key={gcInfo.groupId}
            api={api}
            channel={gcInfo}
            overview={o}
            sessions={sessions}
            rev={rev}
            now={props.now}
            landing={landing}
            members={members}
            onMembers={setMembers}
            tab={sideTab}
            onTab={setSideTab}
            root={openRoot}
            onOpenThread={openThread}
            onBack={() => {
              setMembers(false);
              setPane("side");
            }}
            onGone={() => {
              setPicked(null);
              setPane("side");
            }}
            alert={alert}
            draft={draft}
            onDraft={(v) => setDrafts((cur) => ({ ...cur, [key]: v }))}
            onChanged={refresh}
            onSaid={setSaid}
            serverNow={groupNow}
          />
        ) : gcOther ? (
          <ChatGroupChannelOther
            key={gcOther.groupId}
            api={api}
            other={gcOther}
            secret={!o.me.person}
            as={o.me.name}
            overview={o}
            sessions={sessions}
            rev={rev}
            now={props.now}
            landing={landing}
            members={members}
            onMembers={setMembers}
            tab={sideTab}
            onTab={setSideTab}
            root={openRoot}
            onOpenThread={openThread}
            onBack={() => {
              setMembers(false);
              setPane("side");
            }}
            onGone={() => {
              setPicked(null);
              setPane("side");
            }}
            alert={alert}
            draft=""
            onDraft={() => {}}
            onChanged={refresh}
            onSaid={setSaid}
            serverNow={groupNow}
          />
        ) : (
          <ChatThread
            key={cv?.id}
            sel={cv ?? sel}
            convo={
              cv
                ? {
                    info: convoInfo,
                    listed: convoListed,
                    onLeave: () => leaveConvo(cv.id),
                    leaving: busy,
                    onAdd: () => openForm({ kind: "dm", addTo: { id: cv.id, members: (convoListed?.members ?? []).map((m) => m.name) } }),
                  }
                : null
            }
            overview={o}
            channel={channel}
            direct={direct}
            thread={thread}
            sessions={sessions}
            now={props.now}
            alert={alert}
            scrollToken={`${key}|${sent}`}
            menu={menu?.key ?? null}
            menuAt={menu?.at ?? null}
            onMenu={(k, _by, at) => setMenu(k ? { key: k, ...(at ? { at } : {}) } : null)}
            onClose={closeMenu}
            onPick={pick}
            members={members}
            onMembers={setMembers}
            tab={sideTab}
            onTab={setSideTab}
            replies={{
              api,
              rev,
              landing,
              root: openRoot,
              onOpen: openThread,
              surface: repliesSurface,
              send: sendReply,
              composer: { off, offWord, channel: cv ? (convoInfo?.hasAgent && !ro ? cv.id : null) : sel.kind === "channel" ? sel.id : null, addresses: cv ? (convoInfo ? conversationAddresses(convoInfo) : []) : addrs.list, loadAddresses: cv ? async () => {} : addrs.load, stateOf, familyOf },
              onChanged: refresh,
            }}
            pins={{ api, rev }}
            onBack={() => {
              setMembers(false);
              setPane("side");
            }}
            concluded={endedHere !== null}
            readAs={ro ? readAs : null}
            serverNow={serverNow}
            change={{ editing, deleting: deleting?.id ?? null, focus: focusMsg, onEdit: startEdit, onSave: (id, text) => void saveEdit(id, text), onCancel: cancelEdit, onDelete: askDelete }}
            composer={
              <ChatComposer
                label={label}
                draft={draft}
                onDraft={(v) => setDrafts((cur) => ({ ...cur, [key]: v }))}
                off={endedHere ? "This direct message has ended." : thread.error?.status === 404 && sel.kind === "dm" ? "That conversation is gone, so nothing can be sent." : off}
                offWord={endedHere ? "Ended" : thread.error?.status === 404 && sel.kind === "dm" ? "Gone" : offWord}
                note={note}
                error={sendErr}
                sending={sending}
                onSend={() => void onSend()}
                channel={cv ? (convoInfo?.hasAgent && !ro ? cv.id : null) : sel.kind === "channel" ? sel.id : null}
                addresses={cv ? (convoInfo ? conversationAddresses(convoInfo) : []) : addrs.list}
                loadAddresses={cv ? async () => {} : addrs.load}
                stateOf={stateOf}
                familyOf={familyOf}
                insert={cv ? null : mention}
                commands={ownAgent ? { agent: ownAgent.name, declared: sessions[ownAgent.sessionId]?.capabilities?.commands ?? null, confirmClear: clearAsk, onConfirmClear: setClearAsk, onClear: () => void onSend("/clear") } : undefined}
                noteAction={roThread ? (
                  <button type="button" className="btn sm" data-testid="chat-stop-reading-thread" onClick={() => chooseReader(null)}>
                    Stop reading
                  </button>
                ) : undefined}
              />
            }
          />
        )}
      </div>
      {!ro && <ListRecordLines reads={o.listReads ?? []} />}
      {form?.kind === "channel" && (
        <ChannelModal
          api={api}
          edit={form.edit}
          onClose={() => closeForm()}
          onDone={async (c, say) => {
            // The list is read again first, so the channel is in it when it is selected.
            await overview.reload();
            if (!form.edit) select({ kind: "channel", id: c.id });
            setSaid(say);
            closeForm(!!form.edit);
          }}
        />
      )}
      {form?.kind === "dm" && (
        <DirectModal
          api={api}
          sessions={sessions}
          person={form.person}
          onClose={() => closeForm()}
          search={form.search}
          addTo={form.addTo}
          onDone={async (r: DirectDone) => {
            await overview.reload();
            if (r.kind === "added") {
              await refresh();
              setSaid(r.said);
              closeForm();
              return;
            }
            if (r.kind === "convo") select({ kind: "convo", id: r.id });
            // The conversation is the one the overview lists now, found by this key (an own agent's by the agent), or the fresh one that opens it.
            else select({ kind: "dm", a: "me", b: r.target.sessionId, key: r.target.own ? r.target.sessionId : r.target.thread, fresh: true });
            setSaid(r.said);
            closeForm(false);
          }}
        />
      )}
      {deleting && deletingMsg && <DeleteMessageDialog text={bodyOf(deletingMsg).text} who={lostBy(deletingMsg)} error={deleting.error} busy={deleting.busy} onCancel={cancelDelete} onDelete={() => void doDelete()} />}
      <div className="vh" role="status" aria-live="polite">
        {said}
      </div>
    </section>
  );
}
