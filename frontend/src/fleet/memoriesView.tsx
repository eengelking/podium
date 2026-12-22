// What My memories' pages share (#1402, SPEC 13.8): where the page is (its address), how long ago things were, the badges, and one hook that asks the gated routes again when the stream's content-free `brain` counter moves,
// at most once a second. Nothing here holds the text of a memory.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { IconInfo, IconWarn, IconX } from "./components/Icons";
import { Tip } from "./components/Tip";
import { dropNotice, raiseNotice } from "./components/noticeStore";
import { Panel, Section } from "./admin/Page";
import { whenOf } from "./recordLines";
import { RespondError, type MemoryListRow, type TrashedByKind } from "./respondApi";
import type { QuickKey } from "./memoryListModel";

const MEMORIES_HASH = "#/me/memories";

/** How a list opens when the Overview sends the person to it (#1673): one quick filter pressed, the State filter on Flagged, or sorted by last use. */
export interface ListPreset {
  quick?: QuickKey;
  flagged?: boolean;
  sort?: "used";
  /** A tag chip on a memory's page opens the list with this tag in the search (#1675). */
  tag?: string;
}

export type MemoriesView =
  | { view: "overview" }
  | { view: "global"; preset?: ListPreset }
  | { view: "project"; id: number; preset?: ListPreset }
  | { view: "projectLog"; id: number }
  /** A project's Requests page (#1404); `request` is the one opened in its window. */
  | { view: "requests"; id: number; request?: string }
  /** The Requests page across the projects the person maintains (#1680); `request` is the one opened in its window. */
  | { view: "requestsAll"; request?: string }
  | { view: "memory"; id: string }
  | { view: "trash" }
  | { view: "log" }
  /** The first sync of a folder, for the person to approve (#1411). */
  | { view: "import" }
  /** A sync that stopped before a mass change (#1411). */
  | { view: "paused" }
  /** A memory that changed in two places at once; `id` is the one opened (#1411). */
  | { view: "conflicts"; id?: string }
  /** The proposals of the person's review runs, and the run's start (#1407); `id` is the proposal opened. */
  | { view: "review"; id?: string }
  /** Settings > Reviewer (#1407). */
  | { view: "reviewer" }
  /** The Inbox of memories offered to the person, and the offers they sent (#1405); `id` is the offer opened, `sent` the Sent tab. */
  | { view: "inbox"; id?: string; sent?: boolean }
  /** Settings > Memories and Settings > Tags: their pages come with #1689, and each says so until then. */
  | { view: "settingsMemories" }
  | { view: "settingsTags" };

let searchFocusAsked = false;
/** Asks the list that opens next to put the focus in its search box, as a tag's chip on Settings > Tags does (#1689). */
export const askSearchFocus = (): void => {
  searchFocusAsked = true;
};
/** The search box takes the ask, once. */
export const focusIfAsked = (el: HTMLInputElement | null): void => {
  if (!el || !searchFocusAsked) return;
  searchFocusAsked = false;
  el.focus();
};

const QUICK_KEYS: readonly string[] = ["stale", "down", "never", "since"];
/** The list's opening state an address carries: `?quick=since`, `?state=flagged`, `?sort=used`. Anything else is nothing. */
function presetOf(query: string): ListPreset | undefined {
  const q = new URLSearchParams(query);
  const quick = q.get("quick");
  const out: ListPreset = {
    ...(quick !== null && QUICK_KEYS.includes(quick) ? { quick: quick as QuickKey } : {}),
    ...(q.get("state") === "flagged" ? { flagged: true } : {}),
    ...(q.get("sort") === "used" ? { sort: "used" as const } : {}),
    ...(/^[a-z0-9-]{1,40}$/.test(q.get("tag") ?? "") ? { tag: q.get("tag")! } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}
const queryOf = (p: ListPreset | undefined): string => {
  if (!p) return "";
  const q = new URLSearchParams();
  if (p.quick) q.set("quick", p.quick);
  if (p.flagged) q.set("state", "flagged");
  if (p.sort) q.set("sort", p.sort);
  if (p.tag) q.set("tag", p.tag);
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** Where `#/me/memories/...` points: the page's views have an address each, so a reload and the back button keep the person where they were. An address that names nothing is the overview. */
export function viewOf(hash: string): MemoriesView {
  const rest = hash.startsWith(MEMORIES_HASH) ? hash.slice(MEMORIES_HASH.length) : "";
  const [pathText = "", query = ""] = rest.split("?");
  const path = pathText.split("/").filter(Boolean);
  const [a, b, c] = path;
  const preset = presetOf(query);
  if (a === "global") return preset ? { view: "global", preset } : { view: "global" };
  if (a === "settings") return b === "memories" ? { view: "settingsMemories" } : b === "tags" ? { view: "settingsTags" } : { view: "overview" };
  if (a === "requests") return b && /^[0-9a-f-]{8,64}$/.test(b) ? { view: "requestsAll", request: b } : { view: "requestsAll" };
  if (a === "trash") return { view: "trash" };
  if (a === "log") return { view: "log" };
  if (a === "import") return { view: "import" };
  if (a === "paused") return { view: "paused" };
  if (a === "reviewer") return { view: "reviewer" };
  if (a === "inbox") return b === "sent" ? { view: "inbox", sent: true } : b && /^[0-9a-fA-F-]{8,64}$/.test(b) ? { view: "inbox", id: b } : { view: "inbox" };
  if (a === "review") return b && /^[0-9a-fA-F-]{8,64}$/.test(b) ? { view: "review", id: b } : { view: "review" };
  if (a === "conflicts") return b && /^[0-9a-f-]{36}$/.test(b) ? { view: "conflicts", id: b } : { view: "conflicts" };
  if (a === "memory" && b && /^[0-9a-f-]{8,64}$/.test(b)) return { view: "memory", id: b };
  if (a === "project" && b && /^\d{1,12}$/.test(b)) {
    if (c === "log") return { view: "projectLog", id: Number(b) };
    if (c === "requests") {
      const open = path[3];
      return open && /^[0-9a-f-]{8,64}$/.test(open) ? { view: "requests", id: Number(b), request: open } : { view: "requests", id: Number(b) };
    }
    return preset ? { view: "project", id: Number(b), preset } : { view: "project", id: Number(b) };
  }
  return { view: "overview" };
}

export const hashOf = (v: MemoriesView): string => {
  switch (v.view) {
    case "global":
      return `${MEMORIES_HASH}/global${queryOf(v.preset)}`;
    case "settingsMemories":
      return `${MEMORIES_HASH}/settings/memories`;
    case "settingsTags":
      return `${MEMORIES_HASH}/settings/tags`;
    case "requestsAll":
      return `${MEMORIES_HASH}/requests${v.request ? `/${v.request}` : ""}`;
    case "trash":
      return `${MEMORIES_HASH}/trash`;
    case "log":
      return `${MEMORIES_HASH}/log`;
    case "import":
      return `${MEMORIES_HASH}/import`;
    case "paused":
      return `${MEMORIES_HASH}/paused`;
    case "reviewer":
      return `${MEMORIES_HASH}/reviewer`;
    case "inbox":
      return `${MEMORIES_HASH}/inbox${v.sent ? "/sent" : v.id ? `/${v.id}` : ""}`;
    case "review":
      return `${MEMORIES_HASH}/review${v.id ? `/${v.id}` : ""}`;
    case "conflicts":
      return `${MEMORIES_HASH}/conflicts${v.id ? `/${v.id}` : ""}`;
    case "memory":
      return `${MEMORIES_HASH}/memory/${v.id}`;
    case "project":
      return `${MEMORIES_HASH}/project/${v.id}${queryOf(v.preset)}`;
    case "projectLog":
      return `${MEMORIES_HASH}/project/${v.id}/log`;
    case "requests":
      return `${MEMORIES_HASH}/project/${v.id}/requests${v.request ? `/${v.request}` : ""}`;
    default:
      return MEMORIES_HASH;
  }
};

/** The view the address names now, and again when it changes. */
export function useMemoriesView(): MemoriesView {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return viewOf(hash);
}

const MIN_GAP_MS = 1000;

/**
 * Runs `load` when the page opens and again each time `rev` moves, never more than once a second (SPEC 13.8): a rev that moves inside the second is answered when it ends. `load` is the page's own read of its gated routes.
 * Nothing asks on a timer. Returns a function that reads now, for the page's own change, which does not wait.
 */
export function useLive(rev: number, load: () => Promise<void>, key: string): () => Promise<void> {
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;
  const run = useCallback(async () => {
    last.current = Date.now();
    await loadRef.current();
  }, []);
  useEffect(() => {
    const wait = last.current + MIN_GAP_MS - Date.now();
    if (wait <= 0) void run();
    else {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void run(), wait);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [rev, key, run]);
  return run;
}

/** A refusal in words a person can act on: the server's own words, or that it did not answer. */
export const refusalOf = (e: unknown): string => (e instanceof RespondError ? e.message : e instanceof Error ? e.message : "the server did not answer");

export const codeOf = (e: unknown): string | null => (e instanceof RespondError && typeof e.body.code === "string" ? e.body.code : null);

const DAY = 86_400_000;

/** "3 days ago", "today", "never": the quiet form the lists use. */
export function agoOf(t: number | null, now: number, never = "never"): string {
  if (t === null) return never;
  const d = Math.floor((now - t) / DAY);
  if (d <= 0) return "today";
  return d === 1 ? "yesterday" : `${d} days ago`;
}

export const dayOf = (t: number): string => new Date(t).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

/** The words of the days left in the trash, from the day it is gone for good. */
export function daysLeft(endsAt: number, now: number): string {
  const d = Math.max(0, Math.ceil((endsAt - now) / DAY));
  return d === 1 ? "1 day" : `${d} days`;
}

/** Who deleted a memory, in the words of the board's Recently deleted (#1679): "You", "Your agent main", "An Admin, Dana", "You, approving a review proposal". */
export function deletedBy(kind: TrashedByKind | undefined, name: string | null | undefined): string {
  const who = name || "Someone";
  if (kind === "you") return "You";
  if (kind === "agent") return `Your agent ${who}`;
  if (kind === "review") return "You, approving a review proposal";
  if (kind === "admin") return `An Admin, ${who}`;
  return who;
}

/** Why it was deleted: the reason the deleter gave, or, when none was kept, what the kind says. */
export function deletedWhy(kind: TrashedByKind | undefined, reason: string | undefined): string {
  if (reason) return reason;
  return kind === "agent" ? "Your agent gave no reason." : kind === "you" ? "Deleted in the console." : "No reason was given.";
}

/** The tip on Restore: where it goes back to, and, for an Admin's delete, that it comes back personal. */
export function restoreTip(projectName: string, kind: TrashedByKind | undefined, onPage: boolean): string {
  return `Puts it back in ${projectName} as it was${onPage ? ", with its history" : ""}.${kind === "admin" ? " It comes back personal, because an Admin deleted it." : ""}`;
}

/** The lower-right notice after a restore (#1679, #1506): the memory is back in its project, with Open it when the person is not on its page. */
export function raiseRestored(m: { id: string; name: string; trashedByKind?: TrashedByKind }, project: string, onPage = false): void {
  const id = "memory-restored";
  raiseNotice({
    id,
    severity: "info",
    name: "Restored",
    reply: true,
    onClose: () => dropNotice(id),
    body: (
      <>
        <b>Restored</b> {m.name} is back in {project}
        {m.trashedByKind === "admin" ? ", personal, because an Admin deleted it" : ""}.
      </>
    ),
    actions: onPage ? undefined : (
      <a className="btn sm" href={hashOf({ view: "memory", id: m.id })} onClick={() => dropNotice(id)}>
        Open it
      </a>
    ),
  });
}

/** The lower-right notice after a delete (#1679): where it went, until when, and Undo: restore it. */
export function raiseDeleted(m: { id: string; name: string }, endsAt: number | null, undo: () => void): void {
  const id = "memory-deleted";
  raiseNotice({
    id,
    severity: "info",
    name: "Deleted",
    reply: true,
    onClose: () => dropNotice(id),
    body: (
      <>
        <b>Deleted</b> {m.name} is in Recently deleted{endsAt === null ? "" : ` until ${dayOf(endsAt)}`}.
      </>
    ),
    actions: (
      <button type="button" className="btn sm" onClick={() => (dropNotice(id), undo())}>
        Undo: restore it
      </button>
    ),
  });
}

/**
 * What a change on a memory's page says (#1675, project-requests board 2b: "the confirmation is the notice card"): an Info card in the lower-right stack, with an action where the board draws one (Unpin, Undo).
 * One card per `id`, so a second press replaces the first.
 */
export function raiseSaid(s: { id: string; title: string; text: string; act?: { label: string; run: () => void }; href?: { label: string; href: string } }): void {
  raiseNotice({
    id: s.id,
    severity: "info",
    name: s.title,
    reply: true,
    onClose: () => dropNotice(s.id),
    body: (
      <>
        <b>{s.title}.</b> {s.text}
      </>
    ),
    actions: s.act ? (
      <button
        type="button"
        className="btn sm"
        onClick={() => {
          dropNotice(s.id);
          s.act!.run();
        }}
      >
        {s.act.label}
      </button>
    ) : s.href ? (
      <a className="btn sm" href={s.href.href} onClick={() => dropNotice(s.id)}>
        {s.href.label}
      </a>
    ) : undefined,
  });
}

export const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** One flag as a page tells it (#1586): who, when and why. `reason` is absent from an older server's answer, null for a flag made with no words, and `unsafe` for a vote's flag. */
export interface FlagLine {
  personId?: number;
  person: string;
  at: number;
  reason?: string | null;
}

/** The most characters of a reason the tip on the count shows, then three dots; the memory's page has all of it (#1586). */
const TIP_REASON_MAX = 160;
const REASON_WORDS: Record<string, string> = { wrong: "Wrong", outdated: "Outdated", unsafe: "Unsafe" };
/** A reason as it reads: the console's words capitalised (a vote's `unsafe` is Unsafe), nothing given said so, and anything else as written. */
const reasonWords = (reason: string | null): string => (reason === null || reason === "" ? "No reason given." : (REASON_WORDS[reason] ?? reason));
const cutReason = (text: string): string => {
  const chars = [...text];
  return chars.length > TIP_REASON_MAX ? `${chars.slice(0, TIP_REASON_MAX).join("")}…` : text;
};

/** The words a maintainer reads on "2 Flagged": who flagged it, when, and the first 160 characters of why (an older server sends no reason, and then the tip has names and times). A member never gets them. */
const flagTip = (by: FlagLine[]): string => {
  const head = `Flagged by ${by.length === 1 ? "1 person" : `${by.length} people`}.`;
  if (by.every((f) => f.reason === undefined)) return `${head} ${by.map((f) => `${f.person}, ${whenOf(f.at)}`).join(". ")}`;
  const lines = by.map((f) => {
    const line = `${f.person}, ${whenOf(f.at)}: ${cutReason(reasonWords(f.reason ?? null))}`;
    return /[.…!?]$/.test(line) ? line : `${line}.`;
  });
  return `${head} ${lines.join(" ")} Open the memory for the full reason.`;
};

/**
 * Why a memory was flagged (#1586, mockup/podium-align-my-memories.html and podium-align-admin-memories.html): one row for each flag, with who, when and the reason, drawn as text and wrapped. It is drawn only when the
 * server sent the lines, which it does for the owner of a personal memory, the maintainers of a project one and an Admin who has confirmed the read. `hint` says who reads it.
 */
export function FlagReasons({ by, hint }: { by: FlagLine[]; hint: string }): ReactNode {
  return (
    <Section id="sec-why" title="Why it was flagged" help={hint}>
      <Panel>
        <ul className="mm-rows" data-testid="flag-reasons">
          {by.map((f, i) => (
            <li key={`${f.personId ?? f.person}-${i}`}>
              <div className="mm-rbody">
                <b>{f.person}</b>
                <span className="sub">{whenOf(f.at)}</span>
                <p className={f.reason ? "mm-text0" : "mm-text0 hint"}>{reasonWords(f.reason ?? null)}</p>
              </div>
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}

/**
 * State is a shape, a word and a colour, never colour alone. A flagged project memory says how many different people flagged it when the server told how many (#1404): a member reads the count and
 * nothing else, and a maintainer, who is sent the names, gets them on hover and on focus (the app's Tip, which Escape closes). A memory held back by the flags says Hidden and the count.
 */
/** A memory whose chat was removed (#1515): one badge for the list's Source cell and the page's Source panel, as the board draws it, an info shape, the words and the off colour. */
export function ChatRemovedBadge() {
  return (
    <span className="badge off" data-testid="memory-chat-removed">
      <IconInfo />
      Chat removed
    </span>
  );
}

export function StateBadge({ state, flaggers, hidden, flaggedBy, conflict }: { state: MemoryListRow["state"]; flaggers?: number; hidden?: boolean; flaggedBy?: FlagLine[]; conflict?: boolean }): ReactNode {
  // A sync found the file and this memory both changed (#1677): the state is Conflict until the person settles it, unless a flag or a deletion says more.
  if (conflict && state === "active" && hidden !== true)
    return (
      <span className="badge serious" data-testid="conflict-badge">
        <IconWarn />
        Conflict
      </span>
    );
  if (state === "flagged" || hidden === true) {
    const count = flaggers === undefined ? "Flagged" : `${flaggers} Flagged`;
    const word = flaggedBy && flaggedBy.length > 0 ? <Tip className="tt" text={flagTip(flaggedBy)}>{count}</Tip> : count;
    return (
      <span className="badge bad" data-testid="flag-badge">
        <IconX />
        {hidden === true ? <>Hidden, {word}</> : word}
      </span>
    );
  }
  if (state === "trashed")
    return (
      <span className="badge bad">
        <IconX />
        Deleted
      </span>
    );
  return (
    <span className="badge ok">
      <span className="dot running" aria-hidden="true" />
      Active
    </span>
  );
}

/** The weight as a bar and its number. The bar is full at 10, the cap of what uses add; a vote can take the number past it. */
export function Weight({ w }: { w: number }): ReactNode {
  const pct = Math.max(0, Math.min(100, (w / 10) * 100));
  return (
    <span className="mm-weight" title="How strongly this memory ranks in a search">
      <i style={{ ["--w" as string]: `${pct}%` }} aria-hidden="true" />
      <span>{w.toFixed(1)}</span>
    </span>
  );
}
