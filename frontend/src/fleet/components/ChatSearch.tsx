// Search in Chat (#1036, mockup/podium-align-chat.html sections 6 to 8): the field at the top of the sidebar, above Read as an Admin, and the results in the thread's place, with the filters
// (conversation, author, From and To, issue or milestone), pinned results first under their own heading, and the app's pager. Each audience is its own route and the console merges them
// (`chatSearch.ts`). An Admin who picks group channels they are not in is warned first, with a way to cancel; while the results are open every member is told, the read is kept alive every
// 15 seconds, and Stop ends it. A message's text is only ever a text node, and the query is never put in an address, a log line or local storage.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { onDay, plain, type ChatApi } from "../chatData";
import {
  MERGE_MAX,
  SEARCH_SIZES,
  SEARCH_SIZE_DEFAULT,
  applied as appliedOf,
  asksForAnything,
  bodyOf,
  complete,
  excerptOf,
  freshRead,
  kindOf,
  mergedPage,
  nextCall,
  pickedOf,
  reasonOf,
  refsOf,
  sourcesOf,
  withPage,
  wordsOf,
  type AuthorChoice,
  type ConversationChoice,
  type SearchFilters,
  type SearchItem,
  type SearchSource,
  type SourceRead,
} from "../chatSearch";
import { failReason } from "../useMyPeers";
import { ChDm, ChEye, ChHash, ChLock, ChSearch, ChX } from "./ChatIcons";
import { ChPin } from "./ChatMenu";
import { ReadWarning } from "./GroupChannelReads";
import { PageNav } from "./PageNav";

/** How often an Admin's open results of picked group channels say they are still open. */
const KEEP_ALIVE_MS = 15_000;
/** How long a change of the filters rests before the search runs, so typing in a field asks once. */
const SETTLE_MS = 250;
/** How many suggestions a filter shows. */
const SUGGEST_MAX = 8;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** A list of names in words: `a`, `a and b`, `a, b and c`. */
export const namesOf = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : (names[0] ?? ""));

/**
 * The search field at the top of the sidebar (Q4, C1, C2): above Read as an Admin, with the same space on every side. Enter runs the search; the field keeps what was typed while a result is
 * open, so Enter shows the results again.
 */
export function ChatSearchField(p: { value: string; onChange: (v: string) => void; onSearch: () => void }) {
  return (
    <div className="sx-find" role="search" aria-label="Search Chat">
      <span className="ch-mem-srch">
        <ChSearch />
        <input
          type="search"
          id="chat-search"
          data-testid="chat-search"
          aria-label="Search all your chats"
          placeholder="Search all your chats"
          autoComplete="off"
          maxLength={1000}
          value={p.value}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              p.onSearch();
            }
          }}
        />
      </span>
    </div>
  );
}

/** One suggestion of a filter: a conversation or an author, by id; `off` says why it cannot be chosen. */
interface Suggestion {
  key: string;
  name: string;
  sub: string;
  off?: string;
}

/**
 * A filter that is a search box with suggestions (A6): type to narrow, Up and Down choose, Enter picks, Escape closes the list. With `chosen`, the box shows the chosen name and typing anything
 * else lets it go; without, a pick empties the box for the next one (the chosen ones are chips under the filters).
 */
function SuggestField(p: { label: string; placeholder: string; many: string; options: Suggestion[]; chosen?: string | null; onPick: (key: string) => void; onLetGo?: () => void }) {
  const id = useId();
  const [q, setQ] = useState(p.chosen ?? "");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  // The chosen name is the box's text; when it changes from outside (Clear the filters), the box follows, during render rather than in an effect (docs/PATTERNS.md, UI code).
  const [was, setWas] = useState(p.chosen);
  if (was !== p.chosen) {
    setWas(p.chosen);
    setQ(p.chosen ?? "");
  }
  const needle = p.chosen && q === p.chosen ? "" : q.trim().toLowerCase();
  const matching = p.options.filter((o) => o.name.toLowerCase().includes(needle));
  const shown = matching.slice(0, SUGGEST_MAX);
  const pick = (i: number) => {
    const o = shown[i];
    if (!o || o.off) return;
    setQ(p.chosen === undefined ? "" : o.name);
    setOpen(false);
    p.onPick(o.key);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (shown.length) setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      pick(at);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Tab") setOpen(false);
  };
  const listed = open && shown.length > 0;
  return (
    <div className="f cr-wrap mm-combo">
      <label htmlFor={id}>{p.label}</label>
      <input
        id={id}
        className="field"
        type="text"
        role="combobox"
        aria-expanded={listed}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={listed ? `${id}-o${at}` : undefined}
        autoComplete="off"
        spellCheck={false}
        placeholder={p.placeholder}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setAt(0);
          if (p.chosen && e.target.value !== p.chosen) p.onLetGo?.();
        }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={key}
      />
      <ul className="ch-ac" id={`${id}-list`} role="listbox" aria-label={p.many} hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {shown.map((o, i) => (
          <li key={o.key} id={`${id}-o${i}`} role="option" aria-selected={i === at} aria-disabled={o.off ? true : undefined} onClick={() => pick(i)}>
            <span className="t">
              <b className="h">
                <bdi>{o.name}</bdi>
              </b>
              <span className="r">{o.sub}</span>
              {o.off && <span className="off">{o.off}</span>}
            </span>
          </li>
        ))}
        <li className="ft" role="presentation">
          {shown.length === 0 ? `No ${p.many} match.` : `Showing ${shown.length} of ${matching.length}${matching.length > shown.length ? ". Type more to narrow." : ""}`}
        </li>
      </ul>
    </div>
  );
}

/** What the pane needs to know of the person and their conversations: what the filters suggest, and the names results are shown under. */
export interface SearchContext {
  /** The conversations the Conversation filter offers, the reader's own and, for an Admin, the group channels they are not in. */
  conversations: ConversationChoice[];
  /** The authors the Author filter offers, by id. */
  authors: AuthorChoice[];
  /** The name a thread is shown under now, or null when the reader's lists do not hold it. */
  nameOf: (thread: string) => string | null;
  /** The person an Admin reads as, or null. Search is always the reader's own. */
  readAs: string | null;
  /** Signed in with the admin secret, which names no one and has no Chat of its own to search. */
  secret: boolean;
  /** The reader's name, for the warning's words. */
  as: string;
}

/** The words for a source that could not be searched. */
function sourceWords(s: SearchSource, ctx: SearchContext): string {
  if (s.conversation) return ctx.nameOf(s.conversation) ?? "a conversation";
  return { public: "the public channels", "my-group": "My group", dm: "your Direct Messages", conversations: "your conversations", "group-channels": "your group channels" }[s.route];
}

const authorKey = (a: AuthorChoice): string => (a.kind === "person" ? `person:${a.id}` : `agent:${a.sessionId}`);

/** The author a result names, as a choice for the Author filter, or null for one with no id (a reporter's line). */
function authorOfItem(i: SearchItem): AuthorChoice | null {
  if (!i.author) return null;
  if (i.author.startsWith("person:")) {
    const id = Number(i.author.slice("person:".length));
    return Number.isSafeInteger(id) && id > 0 ? { kind: "person", id, name: i.authorName } : null;
  }
  if (i.author.startsWith("agent:")) return { kind: "agent", sessionId: i.author.slice("agent:".length), name: i.authorName };
  return null;
}

/** What a search read: the merged window, its total, the sources that failed, and whether every source was read to its end. */
interface Found {
  items: SearchItem[];
  total: number;
  failed: { source: SearchSource; err: unknown }[];
  all: boolean;
  /** The conversations the whole list is in, known only when it is all read. */
  conversations: number | null;
  /** A refusal that means nothing could be searched: the admin secret, or the warning asked again. */
  refused: "secret" | "confirm" | null;
}

/** One result: where it is, who wrote it and when, the pinned marker, the text with the words marked and cut to the part around them, its issues and milestones, and the way to its conversation. */
function Hit({ item, words, name, onOpen }: { item: SearchItem; words: string[]; name: string; onOpen: () => void }) {
  const { pieces } = excerptOf(item.text, words);
  const refs = refsOf(item.text);
  const icon = item.thread.startsWith("gch:") ? <ChLock /> : item.thread.startsWith("dm:") || item.thread.startsWith("convo:") ? <ChDm /> : <ChHash />;
  return (
    <li className={`sx-hit${item.pinned ? " pinned" : ""}`} data-testid="chat-search-hit">
      <div className="sx-top">
        <span className="nm">
          {icon}
          <bdi>{name}</bdi>
        </span>
        <span>{kindOf(item.thread)}</span>
        <span>
          <bdi>{item.authorName}</bdi>, {onDay(item.at)}
          {item.editedAt !== null ? ", edited" : ""}
        </span>
        <span className="sp" />
        {item.pinned && (
          <span className="pn-by">
            <ChPin />
            <span>Pinned</span>
          </span>
        )}
      </div>
      <div className="sx-tx">
        {pieces.map((piece, i) => (piece.hit ? <b key={i}>{piece.text}</b> : <span key={i}>{piece.text}</span>))}
      </div>
      <div className="sx-foot">
        {refs.map((r) => (
          <span key={r} className="chip">
            {r}
          </span>
        ))}
        <button type="button" className="btn sm" onClick={onOpen} aria-label={`Open the conversation ${name}, where ${item.authorName} wrote this on ${onDay(item.at)}`}>
          Open the conversation
        </button>
      </div>
    </li>
  );
}

/** Who the scope list says a search covers. */
function Covers() {
  return (
    <div className="sx-scope">
      <b>A search covers what you can read now:</b>
      <ul>
        <li>General and the public channels</li>
        <li>Group channels you are in now. One you left, or an archived one, shows nothing.</li>
        <li>Your own Direct Messages and conversations, and your orchestrators&apos; chats in My group</li>
      </ul>
    </div>
  );
}

export interface SearchPaneProps {
  api: ChatApi;
  /** What was searched for: the field's text when Enter was pressed. */
  query: string;
  /** Counts the searches run, so Enter on the same words asks again. */
  run: number;
  filters: SearchFilters;
  onFilters: (f: SearchFilters) => void;
  ctx: SearchContext;
  /** The console's content-free `chat` signal: the results read again when it moves, so a pin or an edit shows without a refresh. */
  rev: number;
  /** Opens a result's conversation. */
  onOpen: (item: SearchItem, name: string) => void;
  /** Clears the search and its filters and closes the results. */
  onClear: () => void;
  /** Narrow: back to the list. */
  onBack: () => void;
  /** Says something in the page's polite live region. */
  onSaid: (s: string) => void;
  /** Asks for the focus on the pane's heading; each request has its own number. */
  focus: number;
}

/** The results in the thread's place: the start page, the results, no result, an error, the admin secret, and an Admin's search of group channels they are not in. */
export function ChatSearchPane(p: SearchPaneProps) {
  const { api, query, filters, ctx } = p;
  const a = useMemo(() => appliedOf(filters), [filters]);
  const asks = asksForAnything(query, filters, a);
  const picked = pickedOf(filters);
  const pickedKey = [...picked].sort((x, y) => x - y).join(",");
  const others = filters.conversations.filter((c) => c.other);
  const othersNames = namesOf(others.map((c) => c.name));
  // A channel's count of members has no ids, and one person may be in several picked channels, so the sum says only whether anyone is told: with more than one channel no number is shown.
  const othersMembers = others.reduce((n, c) => n + (c.other?.members ?? 0), 0);
  const many = others.length > 1;
  // The picked set the Admin accepted the warning for. A different set asks again; Stop, Clear and closing the results forget it.
  const [confirmed, setConfirmed] = useState("");
  const [warning, setWarning] = useState(false);
  const [lapsed, setLapsed] = useState(false);
  const needsConfirm = picked.length > 0 && confirmed !== pickedKey;
  const [size, setSize] = useState<number>(SEARCH_SIZE_DEFAULT);
  const [at, setAt] = useState(0);
  const sizeId = useId();
  const words = useMemo(() => wordsOf(query), [query]);

  // What identifies one search: the words, the conversations, the filters that are sent, the accepted picks and the run. The reads of a search are kept for its pages.
  const searchKey = JSON.stringify([query, filters.conversations.map((c) => c.thread), a.author ?? null, a.from ?? null, a.to ?? null, a.issue ?? null, a.milestone ?? null, needsConfirm ? null : pickedKey, p.run]);
  const [keyWas, setKeyWas] = useState(searchKey);
  if (keyWas !== searchKey) {
    setKeyWas(searchKey);
    setAt(0);
  }
  const cache = useRef<{ key: string; reads: Map<string, SourceRead> }>({ key: "", reads: new Map() });
  const gen = useRef(0);
  const [found, setFound] = useState<Found | null>(null);
  const [busy, setBusy] = useState(false);
  // Try again reads every source afresh.
  const [tries, setTries] = useState(0);
  const canRun = asks && !needsConfirm && !ctx.secret;
  const sources = useMemo(() => sourcesOf(filters), [filters]);

  useEffect(() => {
    if (!canRun) {
      gen.current += 1;
      setFound(null);
      setBusy(false);
      return;
    }
    const mine = ++gen.current;
    const end = Math.min(MERGE_MAX, (at + 1) * size);
    const readKey = `${searchKey}|${p.rev}|${tries}`;
    const t = setTimeout(() => {
      setBusy(true);
      const reads = new Map(cache.current.key === readKey ? cache.current.reads : []);
      const one = async (s: SearchSource) => {
        let r = reads.get(s.key) ?? freshRead();
        for (let call = nextCall(r, end); call && mine === gen.current; call = nextCall(r, end)) {
          try {
            r = withPage(r, call, await api.search(s.route, bodyOf(query, a, s, call.offset, call.limit)));
          } catch (err) {
            r = { ...r, error: err };
          }
        }
        reads.set(s.key, r);
      };
      void Promise.all(sources.map(one)).then(() => {
        if (mine !== gen.current) return;
        cache.current = { key: readKey, reads };
        const list = sources.map((s) => reads.get(s.key) ?? freshRead());
        const failed = sources.flatMap((s, i) => (list[i]!.error !== null ? [{ source: s, err: list[i]!.error }] : []));
        const codes = failed.map((f) => reasonOf(f.err));
        const refused = codes.some((c) => c === "needs-person" || c === "needs-named-admin") ? "secret" : codes.includes("confirm") ? "confirm" : null;
        const merged = mergedPage(list, at * size, size);
        const all = list.every((r) => r.error === null && complete(r, Number.MAX_SAFE_INTEGER));
        setFound({ ...merged, failed, all, conversations: all ? new Set(list.flatMap((r) => r.items.map((i) => i.thread))).size : null, refused });
        setBusy(false);
        if (refused === "confirm") setConfirmed("");
      });
    }, SETTLE_MS);
    return () => clearTimeout(t);
    // `a`, `sources` and `query` are named by searchKey.
  }, [api, canRun, searchKey, at, size, p.rev, tries]);

  // Says how many results there are, once per search and page, in the page's live region.
  const said = useRef("");
  useEffect(() => {
    if (!found || busy) return;
    const line = found.refused ? "" : found.total === 0 ? "No results." : `${plural(found.total, "result", "results")}. Page ${at + 1}.`;
    if (line && line !== said.current) p.onSaid(line);
    said.current = line;
  }, [found, busy, at]);

  // An Admin's open results of picked group channels say every 15 seconds that they are still open, so the members keep seeing it; not while the tab is hidden. When the server says the
  // search is not open any more, the results go and the Admin is told to search again.
  // Only a search the server made: a picked channel's route that refused (the read could not be recorded) read nothing, and tells no one.
  const reading = !needsConfirm && picked.length > 0 && found !== null && !found.refused && !ctx.secret && !found.failed.some((f) => f.source.picked);
  useEffect(() => {
    if (!reading) return;
    const ids = pickedKey.split(",").map(Number);
    const ping = () => {
      if (document.visibilityState === "hidden") return;
      api.searchReading(ids).catch((err: unknown) => {
        if (reasonOf(err) === "confirm") {
          setConfirmed("");
          setLapsed(true);
        }
      });
    };
    const timer = setInterval(ping, KEEP_ALIVE_MS);
    document.addEventListener("visibilitychange", ping);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ping);
    };
  }, [api, reading, pickedKey]);

  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (p.focus > 0) heading.current?.focus();
  }, [p.focus]);

  const set = (next: Partial<SearchFilters>) => p.onFilters({ ...filters, ...next });
  const stop = () => {
    const names = othersNames;
    setConfirmed("");
    setLapsed(false);
    set({ conversations: filters.conversations.filter((c) => !c.other) });
    p.onSaid(`You stopped searching ${names}. The members' notice clears in about 30 seconds.`);
  };
  const accept = () => {
    setWarning(false);
    setLapsed(false);
    setConfirmed(pickedKey);
  };
  const cancel = () => {
    setWarning(false);
    p.onSaid("Nothing was searched, and no one was told.");
  };
  const removeConversation = (thread: string) => set({ conversations: filters.conversations.filter((c) => c.thread !== thread) });

  // ---- The filters --------------------------------------------------------------------------------------------------------
  const convOptions: Suggestion[] = ctx.conversations
    .filter((c) => !filters.conversations.some((x) => x.thread === c.thread))
    .map((c) => ({ key: c.thread, name: c.name, sub: c.other ? `${kindOf(c.thread)}, not yours: searching it tells its ${plural(c.other.members, "member", "members")}` : kindOf(c.thread) }));
  const authorList = useMemo(() => {
    const out = new Map<string, AuthorChoice>();
    for (const x of ctx.authors) out.set(authorKey(x), x);
    for (const i of found?.items ?? []) {
      const x = authorOfItem(i);
      if (x && !out.has(authorKey(x))) out.set(authorKey(x), x);
    }
    return [...out.values()].sort((x, y) => x.name.localeCompare(y.name));
  }, [ctx.authors, found]);
  const authorOptions: Suggestion[] = authorList.map((x) => ({ key: authorKey(x), name: x.name, sub: x.kind === "person" ? "Person" : "Agent" }));
  const anyFilter = filters.conversations.length > 0 || filters.author !== null || filters.from !== "" || filters.to !== "" || filters.link !== "";
  const clearFilters = () => {
    setConfirmed("");
    p.onFilters({ conversations: [], author: null, from: "", to: "", link: "" });
  };

  const filterRow = (
    <>
      <div className="sx-filters" role="group" aria-label="Filters">
        <SuggestField
          label="Conversation"
          placeholder="Any you can read"
          many="conversations"
          options={convOptions}
          onPick={(k) => {
            const c = ctx.conversations.find((x) => x.thread === k);
            if (c) set({ conversations: [...filters.conversations, c] });
          }}
        />
        <SuggestField
          label="Author"
          placeholder="Anyone"
          many="authors"
          options={authorOptions}
          chosen={filters.author?.name ?? null}
          onPick={(k) => set({ author: authorList.find((x) => authorKey(x) === k) ?? null })}
          onLetGo={() => set({ author: null })}
        />
        <div className="f">
          <label>
            From
            <input className="field" type="date" value={filters.from} max={filters.to || undefined} aria-invalid={a.errors.dates ? true : undefined} aria-describedby={a.errors.dates ? "sx-dates" : undefined} onChange={(e) => set({ from: e.target.value })} />
          </label>
        </div>
        <div className="f">
          <label>
            To
            <input className="field" type="date" value={filters.to} min={filters.from || undefined} aria-invalid={a.errors.dates ? true : undefined} aria-describedby={a.errors.dates ? "sx-dates" : undefined} onChange={(e) => set({ to: e.target.value })} />
          </label>
        </div>
        <div className="f">
          <label>
            Issue or milestone
            <input className="field" type="text" placeholder="1521 or v1.8" value={filters.link} spellCheck={false} aria-invalid={a.errors.link ? true : undefined} aria-describedby={a.errors.link ? "sx-link" : undefined} onChange={(e) => set({ link: e.target.value })} />
          </label>
        </div>
      </div>
      {(a.errors.dates || a.errors.link) && (
        <div className="sx-scope">
          {a.errors.dates && (
            <p className="err" id="sx-dates" role="alert">
              {a.errors.dates}
            </p>
          )}
          {a.errors.link && (
            <p className="err" id="sx-link" role="alert">
              {a.errors.link}
            </p>
          )}
        </div>
      )}
      {filters.conversations.length > 0 && (
        <div className="sx-chosen" role="group" aria-label="Conversations searched">
          {filters.conversations.map((c) => (
            <span key={c.thread} className="chip mm-tag mm-edit">
              {c.other && <ChEye />}
              {/* One text node beside the name, so the chip's gap does not open a space before the comma. */}
              <span>
                <bdi>{c.name}</bdi>
                {c.other ? ", searching it tells its members" : ""}
              </span>
              <button type="button" className="mm-tagx" aria-label={`Remove ${c.name}`} onClick={() => removeConversation(c.thread)}>
                <ChX />
              </button>
            </span>
          ))}
        </div>
      )}
    </>
  );

  // ---- The pane ---------------------------------------------------------------------------------------------------------------
  const title = query.trim() ? `Results for “${query.trim()}”` : asks ? "Results" : "Search chat";
  const total = found?.total ?? 0;
  const pagedTotal = Math.min(total, MERGE_MAX);
  const pages = Math.max(1, Math.ceil(pagedTotal / size));
  const items = found?.items ?? [];
  const pinned = items.filter((i) => i.pinned);
  const rest = items.filter((i) => !i.pinned);
  const nameOf = (thread: string) => ctx.nameOf(thread) ?? others.find((c) => c.thread === thread)?.name ?? kindOf(thread);
  const secret = ctx.secret || found?.refused === "secret";

  let sub: ReactNode;
  if (secret) sub = <span>Signed in with the admin secret</span>;
  else if (!asks) sub = <span>Type words, then narrow with the filters</span>;
  else if (needsConfirm) sub = <span>Nothing searched yet</span>;
  else if (!found || busy) sub = <span>Searching…</span>;
  else
    sub = (
      <>
        <span>
          {total === 0 ? "No results" : plural(total, "result", "results")}
          {found.conversations !== null && total > 0 ? ` in ${plural(found.conversations, "conversation", "conversations")}` : ""}
        </span>
        {total > 0 && <span>Pinned first</span>}
        {reading && (
          <span className="tag crit">
            <ChEye />
            <span>Admin reading {othersNames}</span>
          </span>
        )}
      </>
    );

  const alerts: ReactNode[] = [];
  if (reading)
    alerts.push(
      <div key="reading" className="ch-nav ro crit" role="status" data-testid="chat-search-admin-reading">
        <ChLock />
        <span>
          <b>You are searching {othersNames} as an Admin. You cannot send here.</b>{" "}
          {othersMembers === 0 ? "The other Admins are told" : many ? "All their members are told" : `All ${plural(othersMembers, "member is", "members are")} told`}, in the console and in the reporter, while you search. Podium logs that you searched
          {many ? " them" : " it"}, never the text.
        </span>
        <button type="button" className="btn sm" data-testid="chat-search-stop" onClick={stop}>
          Stop
        </button>
      </div>,
    );
  if (lapsed)
    alerts.push(
      <div key="lapsed" className="ch-nav ro gc-warn" role="status">
        <span>
          <b>Your search of {othersNames} is not open any more.</b> Search again to see it; its members are told again.
        </span>
      </div>,
    );
  if (ctx.readAs !== null && !secret)
    alerts.push(
      <div key="readas" className="ch-nav ro" role="status">
        <ChEye />
        <span>
          You are reading <bdi>{ctx.readAs}</bdi>&apos;s conversations. Search covers your own conversations, never theirs.
        </span>
      </div>,
    );
  const realFailures = (found?.failed ?? []).filter((f) => {
    const c = reasonOf(f.err);
    return c !== "needs-person" && c !== "needs-named-admin" && c !== "confirm";
  });
  if (!secret && realFailures.length > 0 && found)
    alerts.push(
      <div key="err" className="errbox" role="alert" data-testid="chat-search-error">
        {realFailures.length === sources.length
          ? `Could not search: ${plain(failReason(realFailures[0]!.err))}. Nothing was found.`
          : `Could not search ${namesOf(realFailures.map((f) => sourceWords(f.source, ctx)))}: ${plain(failReason(realFailures[0]!.err))}. The results leave ${realFailures.length > 1 ? "them" : "it"} out.`}{" "}
        <button type="button" className="btn sm" onClick={() => setTries((n) => n + 1)}>
          Try again
        </button>
      </div>,
    );

  let body: ReactNode;
  if (secret)
    body = (
      <div className="ch-blank" data-testid="chat-search-secret">
        <b>The admin secret cannot search Chat.</b>
        <p>It names no one, so no one could be told who is searching, and it has no conversations of its own. Sign in with your name and token to search. As an Admin you can then search the group channels you are not in, and every member is told.</p>
        <p className="hint">The admin secret is for setting Podium up, and still opens Admin.</p>
      </div>
    );
  else if (!asks) body = <Covers />;
  else if (needsConfirm)
    body = (
      <div className="sx-scope" data-testid="chat-search-pick">
        <p>
          You are not in <bdi>{othersNames}</bdi>. Searching {many ? "them" : "it"} asks first, and tells {othersMembers === 0 ? "the other Admins" : many ? "their members" : `its ${plural(othersMembers, "member", "members")}`}.
        </p>
        <div className="gc-actrow">
          <button type="button" className="btn pri" aria-haspopup="dialog" data-testid="chat-search-ask" onClick={() => setWarning(true)}>
            Search…
          </button>
        </div>
      </div>
    );
  else if (!found) body = <p className="hint ch-pad">Searching…</p>;
  else if (total === 0 && realFailures.length < sources.length)
    body = (
      <div className="ch-blank" data-testid="chat-search-none">
        <b>{query.trim() ? `No message matches “${query.trim()}”${anyFilter ? " with these filters" : ""}.` : "No message matches these filters."}</b>
        <p>Searched: the conversations you can read now. A group channel you left, and an archived one, are not searched.</p>
        {anyFilter && (
          <div className="gc-actrow">
            <button type="button" className="btn" onClick={clearFilters}>
              Clear the filters
            </button>
          </div>
        )}
      </div>
    );
  else if (items.length > 0)
    body = (
      <ol className="sx-list" aria-label="Search results" aria-busy={busy}>
        {pinned.length > 0 && (
          <li className="ch-day">
            <span>Pinned</span>
          </li>
        )}
        {pinned.map((i) => (
          <Hit key={i.id} item={i} words={words} name={nameOf(i.thread)} onOpen={() => p.onOpen(i, nameOf(i.thread))} />
        ))}
        {rest.length > 0 && pinned.length > 0 && (
          <li className="ch-day">
            <span>Other results</span>
          </li>
        )}
        {rest.map((i) => (
          <Hit key={i.id} item={i} words={words} name={nameOf(i.thread)} onOpen={() => p.onOpen(i, nameOf(i.thread))} />
        ))}
      </ol>
    );

  const atNow = Math.min(at, pages - 1);
  const goPage = useCallback((n: number) => {
    setAt(n);
    heading.current?.focus();
  }, []);

  return (
    <section className="ch-thread sx-pane" aria-labelledby="sx-h" id="sx-pane" data-testid="chat-search-pane">
      <button type="button" className="btn sm ch-back" onClick={p.onBack}>
        Back to the list
      </button>
      <div className="ch-head">
        <div className="ch-head-top">
          <h2 id="sx-h" tabIndex={-1} ref={heading}>
            <span className="nm">
              <bdi>{title}</bdi>
            </span>
          </h2>
          {(asks || query) && (
            <button type="button" className="btn sm" data-testid="chat-search-clear" onClick={p.onClear}>
              Clear search
            </button>
          )}
        </div>
        <div className="sub">{sub}</div>
      </div>
      {alerts.length > 0 && <div className="ch-alert">{alerts}</div>}
      {!secret && filterRow}
      <div className="ch-body sx-body">{body}</div>
      {!secret && found && !needsConfirm && total > 0 && (
        <PageNav label="Search result pages" compact at={atNow} pages={pages} from={atNow * size} shown={items.length} total={total} perPage={size} onPage={goPage}>
          {total > MERGE_MAX && <span className="hint">The first {MERGE_MAX} are paged. Narrow the search with the filters to reach the rest.</span>}
          {total > SEARCH_SIZES[0] && (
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
                {SEARCH_SIZES.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </div>
          )}
        </PageNav>
      )}
      {warning && <ReadWarning search name={othersNames} channels={others.length} members={othersMembers} as={ctx.as} onCancel={cancel} onRead={accept} />}
    </section>
  );
}
