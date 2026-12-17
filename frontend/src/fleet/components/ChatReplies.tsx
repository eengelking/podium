// The Thread tab of Chat's right panel (#1608, mockup/podium-align-chat.html section 2 and 4, D18, D22, A9, A13, A14, Q12, Q16): the replies to one message. There is one tab for every thread. The root stays
// on top, the replies are below it oldest first with a scrollbar of their own, "Earlier messages" loads more above and keeps the reader's place, "Newest replies" returns to the bottom when the reader has
// scrolled up, and the message box stays at the bottom of the panel. A reply is written here and shows here and never in the main chat. It reads again whenever the console's content-free `chat` signal moves,
// so a reply from anyone and the root's count appear without a reload. A message's text is only ever a text node.
import { useMemo, useState, type ReactNode, type RefObject } from "react";
import { authorKey, continuesRun, PAGE_SIZE, repliesWord, type Address, type ChatApi, type ChatOverview, type ChannelMessage, type ConversationMessage, type DirectMessage } from "../chatData";
import type { Landing } from "../landing";
import type { SessionView } from "../types";
import { useReplies, type ReplySurface, type ThreadMessage } from "../useChat";
import { hm } from "../trafficData";
import { ChatComposer } from "./ChatComposer";
import { ChatMenu, messageMenu, type MenuAct } from "./ChatMenu";
import { agentState } from "./ChatSidebar";
import { DeleteMessageDialog, Message, agentRefOf, bodyOf, hasMenu, mineOf, noPeriod, replyOf, tombstone, whyNot, type MessageActs } from "./ChatThread";
import { useOwnMessageNav } from "./useOwnMessageNav";
import { ThreadBody, fail, useRowActs, useThreadEditing, useThreadSettled } from "./useThreadEditing";
import type { StateKind } from "./Chips";
import type { ModelFamily } from "../types";

/** What the page gives the Thread tab: which thread is open, how another opens, and how a reply is written. */
export interface RepliesProps {
  api: ChatApi;
  rev: number;
  landing: Landing;
  /** The id of the message whose thread is open, or null before any is (the tab then says how to open one, A14). */
  root: string | null;
  /** Opens (or swaps to) the thread of a message: the panel shows the Thread tab. */
  onOpen: (id: string) => void;
  /** Where the replies are read from and changed; null where there is no thread to open (a Direct Message that ended). */
  surface: ReplySurface | null;
  /** Posts a reply to the root through the audience's own route. It answers a sentence to show when it posted with a warning, or null; a refusal throws. */
  send: (text: string, root: string) => Promise<string | null>;
  /** What the reply box shares with the chat's box: why it is off, and what `@` can mean. */
  composer: { off: string | null; offWord?: string | null; channel: string | null; addresses: Address[]; loadAddresses: () => Promise<void>; stateOf: (a: Address) => StateKind | null; familyOf?: (a: Address) => ModelFamily | undefined };
  /** The page reads again after a reply (the roots' counts, the list's unread). */
  onChanged: () => Promise<void>;
}

/** What the thread draws a row with, which only the surface that holds it knows. */
export interface RepliesContext {
  label: string;
  overview: ChatOverview;
  sessions: Record<string, SessionView>;
  now: number;
  people: readonly string[];
  /** An Admin reads: nothing can be sent or changed. */
  readOnly: boolean;
  /** A Direct Message's words under a message: the link's pause, its owner, whether it crosses owners and who paused it. */
  delivery: { paused: boolean; owner: string; across: boolean; heldBy: string | undefined };
  /** Where a channel author's agent runs, or null. */
  machineOf: (ref: string) => string | null;
}

type Any = ChannelMessage | DirectMessage | ConversationMessage;

/** Edit and delete of one's own reply, through the route of the audience that holds it (the same routes as a message of the main chat). */
function changeFor(api: ChatApi, s: ReplySurface): { edit: (id: string, text: string) => Promise<Any>; remove: (id: string) => Promise<Any> } {
  if (s.kind === "channel") return { edit: async (id, text) => (await api.editChannelMessage(s.id, id, text)).message, remove: async (id) => (await api.deleteChannelMessage(s.id, id)).message };
  if (s.kind === "gch") return { edit: async (id, text) => (await api.editGroupChannelMessage(s.id, id, text)).message, remove: async (id) => (await api.deleteGroupChannelMessage(s.id, id)).message };
  if (s.kind === "dm") return { edit: async (id, text) => (await api.editDmMessage(s.a, s.b, id, text)).message, remove: async (id) => (await api.deleteDmMessage(s.a, s.b, id)).message };
  return { edit: async (id, text) => (await api.editConversationMessage(s.id, id, text)).message, remove: async (id) => (await api.deleteConversationMessage(s.id, id)).message };
}

const noop = () => {};
/** The acts of a row that has no menu and no count: the thread's own root. */
const NO_ACTS: MessageActs = { onSave: noop, onCancel: noop, onContext: noop, onSender: noop };

export function ChatReplies(p: RepliesProps & RepliesContext): ReactNode {
  if (p.root === null || p.surface === null) {
    return (
      <p className="hint ch-mem-none" data-testid="chat-thread-how">
        No thread is open. Open a message's menu (right-click it, long press it, or press Enter on it) and choose Open thread, or click the replies under a message.
      </p>
    );
  }
  // Another thread is another view: its draft, its place and its edits are not carried over.
  return <OpenThread key={`${p.root}`} {...p} root={p.root} surface={p.surface} />;
}

function OpenThread(p: RepliesProps & RepliesContext & { root: string; surface: ReplySurface }) {
  const o = p.overview;
  const t = useReplies(p.api, p.surface, p.root, p.rev, p.landing);
  const change = useMemo(() => changeFor(p.api, p.surface), [p.api, p.surface]);
  const byId = useMemo(() => new Map(t.messages.map((m) => [m.id, m])), [t.messages]);
  const ed = useThreadEditing<Any>({ wasText: (id) => (byId.get(id) ? bodyOf(byId.get(id)!).text : ""), edit: change.edit, patch: t.patch, remove: change.remove });
  const { editing, deleting, setDeleting, menu, setMenu, focus, refocus, section, body, near, grew, startEdit, askDelete, closeMenu, doDelete } = ed;
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const nav = useOwnMessageNav<ThreadMessage>({
    messages: t.messages,
    isMine: (m) => mineOf(m, o.me),
    whyNot,
    hasMenu: (m) => hasMenu(m, o.me),
    hasSender: () => false,
    readOnly: p.readOnly,
    saidOf: (m) => {
      const b = bodyOf(m);
      const gone = !!b.deletedAt;
      return `Your reply, ${hm(m.at)}: ${noPeriod(gone ? tombstone(m, o.me) : b.text.trim())}. ${whyNot(m) || "Press E to edit or Delete to delete."}`;
    },
    focus,
    onEdit: startEdit,
    onDelete: askDelete,
    openMenu: (m, _which, _by, at) => setMenu({ key: `m:${m.id}`, at }),
    list: body,
    section,
  });
  const acts = useRowActs(ed, nav);
  const newest = t.messages[t.messages.length - 1]?.id ?? null;
  const oldest = t.messages[0]?.id ?? null;
  // The newest reply in view when the thread opens and when one arrives while the reader is at the bottom; earlier ones that come in above keep the place being read.
  useThreadSettled(ed, { api: p.api, thread: "", marks: false, loaded: t.loaded, status: t.error?.status, onGone: noop, newest, oldest, newestRow: newest, unread: 0 });

  const conts = continuesRun(t.messages.map((m) => ({ author: authorKey(m), at: m.at })));
  const row = (m: ThreadMessage, cont: boolean, at: number, root: boolean) => {
    const mine = mineOf(m, o.me);
    const ref = agentRefOf(m, mine);
    const session = ref === null ? undefined : p.sessions[ref];
    const yours = !root && mine && !p.readOnly;
    return (
      <Message
        key={m.id}
        m={m}
        re={root ? null : replyOf(m, byId)}
        meId={o.me.id}
        meName={o.me.name}
        now={p.now}
        paused={p.delivery.paused}
        owner={p.delivery.owner}
        across={p.delivery.across}
        heldBy={p.delivery.heldBy}
        people={p.people}
        machine={ref !== null && m.channel ? p.machineOf(m.channel.authorRef) : null}
        agent={ref === null ? null : agentState(p.sessions, ref, null, false)}
        family={session?.modelFamily ?? null}
        model={session?.model ?? null}
        cont={cont}
        tab={root ? -1 : nav.roving.itemProps(at).tabIndex}
        idx={at}
        marked={yours && (menu?.key === `m:${m.id}` || deleting?.id === m.id)}
        editing={yours && editing?.id === m.id ? editing : null}
        menu={yours && hasMenu(m, o.me) && editing?.id !== m.id}
        sender={false}
        acts={root ? NO_ACTS : acts}
      />
    );
  };

  const openOwn = menu?.key.startsWith("m:") ? (byId.get(menu.key.slice(2)) ?? null) : null;
  const pickOwn = (act: MenuAct) => {
    if (!openOwn) return;
    if (act === "delete-message") askDelete(openOwn.id);
    else if (act === "edit-message") startEdit(openOwn.id);
  };
  const deletingMsg = deleting ? (byId.get(deleting.id) ?? null) : null;

  const gone = t.loaded && t.error?.status === 404;
  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setErr(null);
    try {
      const warned = await p.send(text, p.root);
      setDraft("");
      near.current = true;
      if (warned) setErr(warned);
      // Both land together, so the reply and the root's new count are drawn once.
      await Promise.all([t.reload(), p.onChanged()]);
    } catch (e) {
      setErr(fail(e, "send", "Nothing was sent."));
    }
    setSending(false);
  };
  const off = p.readOnly ? "You are reading as an Admin, so nothing can be sent here." : gone ? "That thread is gone, so nothing can be sent." : p.composer.off;
  const offWord = p.readOnly ? "An Admin cannot send here" : gone ? "Gone" : (p.composer.offWord ?? null);

  if (gone) {
    return (
      <p className="hint ch-mem-none" role="alert" data-testid="chat-thread-gone">
        This thread cannot be read. Its message was removed, or it is not in a conversation you can read.
      </p>
    );
  }
  return (
    <div className="pn-thr" data-testid="chat-thread-replies" ref={section as RefObject<HTMLDivElement>} onKeyDown={nav.fromBox}>
      <div className="pn-root" data-testid="chat-thread-root">
        {t.root ? <ol className="ch-msgs">{row(t.root, false, 0, true)}</ol> : <p className="hint">{t.loaded ? "" : "Loading…"}</p>}
      </div>
      <p className="pn-meta" role="status" data-testid="chat-thread-count">
        {t.loaded ? repliesWord(t.total) : ""}
      </p>
      <ThreadBody bodyRef={body} near={near} error={t.error} loaded={t.loaded} replies>
        <div className="ch-flow">
          {(t.older || t.total > PAGE_SIZE) && (
            <div className="ch-earlier">
              <span role="status">
                Showing {t.messages.length} of {t.total}
              </span>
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
          )}
          <div role="log" aria-label="Replies" aria-live="polite" aria-relevant="additions" aria-atomic="false">
            <ol className="ch-msgs" {...nav.listProps}>
              {t.messages.map((m, i) => row(m, conts[i]!, i, false))}
            </ol>
          </div>
          {t.messages.length === 0 && <p className="hint ch-mem-none">No replies yet. Write the first one below.</p>}
        </div>
      </ThreadBody>
      <ChatComposer
        label="Reply in thread"
        placeholder="Reply in thread"
        draft={draft}
        onDraft={setDraft}
        off={off}
        offWord={offWord}
        note="Replies stay in this thread. Enter sends."
        error={err}
        sending={sending}
        onSend={() => void send()}
        channel={p.composer.channel}
        addresses={p.composer.addresses}
        loadAddresses={p.composer.loadAddresses}
        stateOf={p.composer.stateOf}
        {...(p.composer.familyOf ? { familyOf: p.composer.familyOf } : {})}
      />
      {openOwn && <ChatMenu key={openOwn.id} spec={messageMenu(bodyOf(openOwn))} at={menu?.at} onPick={pickOwn} onClose={closeMenu} onBlocked={() => nav.setSaid(whyNot(openOwn))} closeOnScroll />}
      <span className="vh" role="status" aria-live="polite" data-testid="chat-reply-said">
        {nav.said}
      </span>
      {deleting && deletingMsg && (
        <DeleteMessageDialog
          text={bodyOf(deletingMsg).text}
          who="It will be deleted for everyone who can read this thread."
          error={deleting.error}
          busy={deleting.busy}
          onCancel={() => {
            setDeleting(null);
            refocus(deleting.id);
          }}
          onDelete={() => void doDelete()}
        />
      )}
    </div>
  );
}
