// Pins in Chat (#1036, mockup/podium-align-chat.html sections 1 to 3): the marker on a pinned message, the strip of the newest pins at the top of a conversation, and the
// Pinned view of the right panel with its pager. Each conversation reads its pins through its own route (`PinPlace`), so no answer holds the text of two audiences. Every
// list reads again when the console's content-free `chat` signal moves (`rev`), so a pin or an unpin by anyone shows without a refresh. A message's text is only ever a
// text node.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { onDay, repliesWord, type ChatApi, type PinItem, type PinMark, type PinMemoryInfo, type PinMemoryState, type UnpinChoice, type UnpinOutcome } from "../chatData";
import { PinChooseDialog, UnpinDialog, asksForProject, unpinAsks } from "./PinMemoryDialogs";
import { RespondError } from "../respondApi";
import { ChPin, NOT_YOUR_PIN, type PinChoice } from "./ChatMenu";
import { IconClock } from "./Icons";
import { PageNav } from "./PageNav";
import { fail } from "./useThreadEditing";

/** Where a conversation's pins are read and changed: its path under Chat, the person an Admin reads it as (a group's), and its name for the words. */
export interface PinPlace {
  /** The conversation's own path (`/channels/general`, `/group-channels/3`, `/conversations/<id>`, `/dm/<a>/<b>`); it is also the key of what was read. */
  path: string;
  owner: string | null;
  label: string;
}

/** Who looks: their person id (null for the admin secret) and whether they are an Admin, the two things that say who may unpin. */
export interface PinViewer {
  id: number | null | undefined;
  admin: boolean;
}

/** The pinner may unpin, and an Admin may; the admin secret, which is no person, may not. Never by name: the id decides (#1036). */
export const mayUnpin = (by: { id: number | null }, me: PinViewer): boolean => typeof me.id === "number" && (me.admin || by.id === me.id);

/** The Rows per page choices of the Pinned view, and its default (DECISIONS: the standards' paging rule). */
const PIN_SIZES = [25, 50, 100] as const;
export const PIN_SIZE_DEFAULT = 50;
/** How many pins the strip shows. */
const STRIP_SIZE = 3;

/** What a pinned row says of its message, whichever audience it is from: who wrote it and its text. Null when the message is gone. */
export function pinnedOf(v: unknown): { author: string; text: string } | null {
  if (!v || typeof v !== "object") return null;
  const m = v as Record<string, unknown>;
  const text = typeof m.text === "string" ? m.text : "";
  if (typeof m.authorName === "string") return { author: m.mine === true ? "You" : m.authorName, text };
  const from = m.from as { name?: unknown } | undefined;
  if (from && typeof from.name === "string") return { author: from.name, text };
  const author = m.author as { name?: unknown; you?: unknown } | undefined;
  if (author && typeof author === "object" && typeof author.name === "string") return { author: author.you === true ? "You" : author.name, text };
  return null;
}

/** The words of what a pin holds (#1515), as the accepted board draws them: the project by name where there is one, and how many people read a shared one. */
function memoryWords(state: "memory" | "shared", project: string | null | undefined, people: number | null | undefined): string {
  if (state === "shared") return typeof people === "number" ? `Shared memory, ${people} ${people === 1 ? "person" : "people"}` : "Shared memory";
  return project ? `${project} memory` : "Personal memory";
}

/**
 * What a pin holds (#1515): a memory, one the conversation's members read, or a request a project's maintainers decide. Nothing for a pin from before #1515. A request that waits is a state, so in a
 * pinned row (the strip, the Pinned list) it is the board's badge, a clock and the words "Waiting for <project>'s maintainers"; beside the message it is the short chip "Waiting for <project>".
 */
export function PinMemoryChip({ state, project, people, row = false }: { state: PinMemoryState | undefined; project?: string | null; people?: number | null; row?: boolean }) {
  if (!state) return null;
  if (state === "request") {
    const who = project ?? "a project";
    return row ? (
      <span className="badge soon" data-testid="chat-pin-memory">
        <IconClock />
        Waiting for {project ? `${project}'s` : "a project's"} maintainers
      </span>
    ) : (
      <span className="chip" data-testid="chat-pin-memory">
        Waiting for {who}
      </span>
    );
  }
  return (
    <span className="chip" data-testid="chat-pin-memory">
      {memoryWords(state, project, people)}
    </span>
  );
}

/** The marker on a pinned message: who pinned it, in words, and what the pin holds. */
export function PinBy({ pin }: { pin: PinMark }) {
  return (
    <span className="pn-by" data-testid="chat-pinned-by" title={`Pinned ${onDay(pin.at)}`}>
      <ChPin />
      <span>Pinned by {pin.byName}</span>
      <PinMemoryChip state={pin.memory} project={pin.project} people={pin.people} />
    </span>
  );
}

/** How many replies a pinned message has (#1608): a pinned root with replies is a pinned thread. */
function repliesOf(v: unknown): number {
  const n = v && typeof v === "object" ? (v as { replyCount?: unknown }).replyCount : 0;
  return typeof n === "number" && n > 0 ? n : 0;
}

/** The meta line of a pinned row: its author, who pinned it and when, and how many replies a pinned thread has. */
const metaOf = (it: PinItem<unknown>): string => {
  const d = pinnedOf(it.message);
  const n = repliesOf(it.message);
  return `${d ? d.author : "Message no longer here"}, pinned by ${it.pinnedBy.name}, ${onDay(it.pinnedAt)}${n ? `, ${repliesWord(n)}` : ""}`;
};

/** The first line of a pinned message's text, for a row that ellipsizes it; the whole text is its title. */
const firstLine = (t: string): string => t.trim().split(/\r?\n/, 1)[0] ?? "";

/**
 * Pin and unpin a message of one conversation, with the server's words for a refusal. `onDone` says what happened in the page's live region. A refusal shows as `error` until the next
 * action, and the lists follow on the `chat` signal the change raises.
 */
function usePinActions(api: ChatApi, place: PinPlace | null, me: PinViewer, onDone: (said: string) => void, onChanged?: () => void) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The question a pin or an unpin asks first (#1515), with the refusal that came back from it, shown inside it.
  const [ask, setAsk] = useState<{ kind: "pin"; id: string } | { kind: "unpin"; id: string; info: PinMemoryInfo } | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const said = (o?: UnpinOutcome | null): string =>
    o === "deleted" ? "Message unpinned. Its memory is in Recently deleted for 30 days." : o === "asked" ? "Message unpinned. Its project's maintainers were asked to remove the memory." : o === "withdrawn" ? "Message unpinned. The request was withdrawn." : o === "kept" || o === "pin-only" ? "Message unpinned. The memory stays active." : "Message unpinned.";
  const run = useCallback(
    async (id: string, pin: boolean, choice?: number | "me" | UnpinChoice, inDialog = false) => {
      if (!place) return;
      setBusy(id);
      setError(null);
      setAskError(null);
      try {
        if (pin) {
          await api.pin(place.path, id, place.owner, choice as number | "me" | undefined);
          onDone(typeof choice === "number" ? "Message pinned. The request was sent to the project's maintainers." : "Message pinned. It is a memory now.");
        } else {
          const out = await api.unpin(place.path, id, place.owner, choice as UnpinChoice | undefined);
          onDone(said(out.memory));
        }
        setAsk(null);
        onChanged?.();
      } catch (e) {
        const words = e instanceof RespondError && e.status < 500 ? e.message : fail(e, pin ? "pin the message" : "unpin the message", pin ? "It is not pinned." : "It is still pinned.");
        if (inDialog) setAskError(words);
        else setError(words);
      } finally {
        setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `said` is pure
    [api, place, onDone, onChanged],
  );
  /** A channel's pin asks which project first; any other pin makes the pinner's own memory at once. */
  const pin = (id: string) => {
    if (place && asksForProject(place.path)) {
      setAskError(null);
      setAsk({ kind: "pin", id });
    } else void run(id, true);
  };
  /** An unpin reads what the pin holds, counts only, and asks only when there is a choice to make (#1515). An older server, with no such read, unpins as before. */
  const unpin = (id: string) => {
    void (async () => {
      let info: PinMemoryInfo | null = null;
      try {
        info = await api.pinMemory(id);
      } catch (e) {
        if (!(e instanceof RespondError && e.status === 404)) {
          setError(fail(e, "read what the pin holds", "It is still pinned."));
          return;
        }
      }
      const mine = info ? info.pinnedBy.id === me.id : true;
      if (info && unpinAsks(info, mine)) {
        setAskError(null);
        setAsk({ kind: "unpin", id, info });
      } else void run(id, false);
    })();
  };
  const where = place?.label ?? "";
  const dialog =
    ask === null ? null : ask.kind === "pin" ? (
      <PinChooseDialog where={where} busy={busy === ask.id} error={askError} onPin={(m) => void run(ask.id, true, m, true)} onClose={() => setAsk(null)} />
    ) : (
      <UnpinDialog
        info={ask.info}
        where={where}
        pinnedBy={ask.info.pinnedBy.name}
        mine={ask.info.pinnedBy.id === me.id}
        busy={busy === ask.id}
        error={askError}
        onUnpin={(c) => void run(ask.id, false, c, true)}
        onClose={() => setAsk(null)}
      />
    );
  return { error, busy, clear: () => setError(null), pin, unpin, dialog };
}

/**
 * A read of a conversation's pins, again on each `chat` signal and when asked. A failed read keeps what was shown and says so; it reads again on the next signal. `scope` names the conversation
 * read: when it changes, what was shown of the last one goes at once, so a read that fails for the new one never leaves the old one's pins under its name.
 */
function usePinRead<R>(read: (() => Promise<R>) | null, deps: readonly unknown[], scope: string) {
  const [data, setData] = useState<R | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  const seq = useRef(0);
  const live = useRef(read);
  live.current = read;
  const was = useRef(scope);
  useEffect(() => {
    if (was.current !== scope) {
      was.current = scope;
      setData(null);
      setError(null);
    }
    const r = live.current;
    if (!r) {
      setData(null);
      return;
    }
    const at = ++seq.current;
    // A read that has no route (an older server, or a page drawn without pins) shows nothing rather than an error.
    void (async () => {
      try {
        const got = await r();
        if (at === seq.current) {
          setData(got);
          setError(null);
        }
      } catch (e) {
        if (at === seq.current) setError(e instanceof RespondError ? e.message : null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the read is named by its deps
  }, [...deps, n]);
  return { data, error, reload: () => setN((x) => x + 1) };
}

/** The strip's read: the newest three pins and how many there are. Its total is the header's count too. */
function usePinStrip(api: ChatApi, place: PinPlace | null, rev: number) {
  const r = usePinRead(place ? () => api.pinStrip(place.path, STRIP_SIZE, place.owner) : null, [place?.path, place?.owner, rev], `${place?.path}|${place?.owner}`);
  return { items: r.data?.items ?? [], total: r.data?.total ?? 0, reload: r.reload };
}

/**
 * Everything a thread needs of its pins (#1036): the strip's read, pin and unpin with the server's words for a refusal, and what each message's menu offers. `readOnly` is an Admin reading a
 * conversation that is not theirs, who may unpin there and never pin. `place` is null where nothing can be pinned (a conversation that ended).
 */
export function usePins(api: ChatApi, place: PinPlace | null, rev: number, me: PinViewer, readOnly: boolean, onSaid: (s: string) => void) {
  const strip = usePinStrip(api, place, rev);
  const acts = usePinActions(api, place, me, onSaid, strip.reload);
  const choice = (pinned: PinMark | null | undefined, deleted: boolean): PinChoice | null => {
    if (!place || deleted || typeof me.id !== "number") return null;
    if (pinned) return { pinned: true, can: false, mayUnpin: mayUnpin({ id: pinned.byId }, me) };
    return readOnly ? null : { pinned: false, can: true, mayUnpin: false };
  };
  return { strip, acts, choice };
}

/** The header's count of pins, beside the conversation's other tags; none when nothing is pinned. */
export function PinTag({ total }: { total: number }) {
  if (total <= 0) return null;
  return (
    <span className="tag" data-testid="chat-pin-count">
      <ChPin /> {total} pinned
    </span>
  );
}

/** An Unpin button: on for the pinner and an Admin, otherwise off and saying who can, so the person learns why. */
function UnpinButton(p: { it: PinItem<unknown>; me: PinViewer; busy: boolean; onUnpin: (id: string) => void; onBlocked: (why: string) => void }) {
  const ok = mayUnpin(p.it.pinnedBy, p.me);
  const d = pinnedOf(p.it.message);
  return (
    <button
      type="button"
      className="btn sm"
      aria-disabled={ok ? undefined : true}
      title={ok ? undefined : NOT_YOUR_PIN}
      aria-label={`Unpin ${d ? `the message by ${d.author}` : "the message"}`}
      disabled={p.busy}
      onClick={() => (ok ? p.onUnpin(p.it.messageId) : p.onBlocked(NOT_YOUR_PIN))}
    >
      Unpin
    </button>
  );
}

/** The text of a pinned row: the first line, the whole text as its title. A message that is gone says so. */
function RowText({ it, onThread }: { it: PinItem<unknown>; onThread?: ((id: string) => void) | undefined }) {
  const d = pinnedOf(it.message);
  const thread = repliesOf(it.message) > 0;
  const text = (
    <bdi>
      {thread ? "Thread: " : ""}
      {d ? firstLine(d.text) || "(no text)" : "This message is no longer here."}
    </bdi>
  );
  // A pinned thread opens its thread when clicked (#1608, A9): its title is the control.
  return thread && onThread ? (
    <b title={d?.text}>
      <button type="button" className="pn-open" data-testid="chat-pin-open-thread" aria-label={`Open the thread: ${d ? firstLine(d.text) || "(no text)" : "message"}`} onClick={() => onThread(it.messageId)}>
        {text}
      </button>
    </b>
  ) : (
    <b title={d?.text}>{text}</b>
  );
}

/**
 * The strip at the top of a conversation (#1036, D3): its three newest pins, newest first, with how many there are and Show all, which opens the Pinned view of the right panel. A
 * conversation with no pin has no strip.
 */
export function ChatPinStrip(p: { onThread?: ((id: string) => void) | undefined; label: string; items: PinItem<unknown>[]; total: number; me: PinViewer; busy: string | null; controls: string; onUnpin: (id: string) => void; onBlocked: (why: string) => void; onShowAll: () => void }) {
  if (p.total === 0 || p.items.length === 0) return null;
  return (
    <div className="pn-strip" role="region" aria-label={`Pinned in ${p.label}`} data-testid="chat-pin-strip">
      <div className="pn-h">
        <ChPin />
        <span>
          Pinned <span className="n">{p.total}</span>
        </span>
        <span className="sp" />
        <span className="n" role="status">
          Showing {p.items.length} of {p.total}
        </span>
        <button type="button" className="btn sm" aria-controls={p.controls} onClick={p.onShowAll}>
          Show all {p.total}
        </button>
      </div>
      <ul>
        {p.items.map((it) => (
          <li key={it.messageId} className="pn-it" data-testid="chat-pin-row">
            <span className="t">
              <RowText it={it} onThread={p.onThread} />
              <span>
                {metaOf(it)} <PinMemoryChip state={it.memory} project={it.project} people={it.people} row />
              </span>
            </span>
            <UnpinButton it={it} me={p.me} busy={p.busy === it.messageId} onUnpin={p.onUnpin} onBlocked={p.onBlocked} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Pinned view of the right panel (#1036, Q11, Q14, A15): every pin of the conversation, newest first, paged by the server. The footer is the Files, Plan and left-list footer (PageNav,
 * compact) with Rows per page on its own row. An empty list has no footer, and a list that fits in the smallest page shows its count only.
 */
export function ChatPinnedView(p: { onThread?: (id: string) => void; api: ChatApi; place: PinPlace; rev: number; me: PinViewer; busy: string | null; onUnpin: (id: string) => void; onBlocked: (why: string) => void }) {
  const [at, setAt] = useState(0);
  const [size, setSize] = useState<number>(PIN_SIZE_DEFAULT);
  const sizeId = useId();
  const r = usePinRead(() => p.api.pins(p.place.path, at + 1, size, p.place.owner), [p.place.path, p.place.owner, at, size, p.rev], `${p.place.path}|${p.place.owner}`);
  const total = r.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / size));
  // A page past the end (pins went while it was open) goes back to the last one that has any.
  useEffect(() => {
    if (r.data && at > 0 && at >= pages) setAt(pages - 1);
  }, [r.data, at, pages]);
  const items = r.data?.items ?? [];
  return (
    <>
      {r.error && (
        <p className="hint ch-mem-none" role="alert">
          Could not read the pins: {r.error} It reads again when something changes.
        </p>
      )}
      <div className="ch-mem-list" data-testid="chat-pinned">
        {!r.data ? (
          <p className="hint ch-mem-none">Loading…</p>
        ) : items.length === 0 ? (
          <p className="hint ch-mem-none">No pinned messages yet. Pin one from its menu.</p>
        ) : (
          <ul>
            {items.map((it) => (
              <li key={it.messageId} className="ch-mem-row" data-testid="chat-pinned-row">
                <span className="ch-mem-t pn-row">
                  <RowText it={it} onThread={p.onThread} />
                  <span>
                    {metaOf(it)} <PinMemoryChip state={it.memory} project={it.project} people={it.people} row />
                  </span>
                </span>
                <UnpinButton it={it} me={p.me} busy={p.busy === it.messageId} onUnpin={p.onUnpin} onBlocked={p.onBlocked} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {total > 0 && (
        <PageNav label="Pinned pages" compact at={Math.min(at, pages - 1)} pages={pages} from={Math.min(at, pages - 1) * size} shown={items.length} total={total} perPage={size} onPage={setAt}>
          {total > PIN_SIZES[0] && (
            <div className="pn-rows">
              <label className="hint" htmlFor={sizeId}>
                Rows per page
              </label>
              <select
                className="field sm"
                id={sizeId}
                value={size}
                onChange={(e) => {
                  setSize(Number(e.target.value));
                  setAt(0);
                }}
              >
                {PIN_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          )}
        </PageNav>
      )}
    </>
  );
}
