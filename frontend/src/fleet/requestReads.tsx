// An Admin reading the words of a request between a person's own reporters (#1389, PROJECT.md "An Admin Never Reads in Silence",
// mockup/podium-admin-request-read.html): the person's side. One read of GET /respond/request-reads, asked again when the stream's content-free `reads` counter
// moves and when a live read's `until` passes (a ping wakes no one). The same records are drawn on My reporters, on the conversation a held message belongs to
// (Chat and Traffic) and counted in the top bar. A record is marked seen only once its line has been drawn. Nothing here holds any of the words that were read.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./chat.css";
import { adminWho, onDay } from "./chatData";
import { ChEye } from "./components/ChatIcons";
import { ADMIN } from "./people";
import { RespondError, type RequestReadRecord } from "./respondApi";
import { useDismissed } from "./sessionReads";
import { useResetForSignIn, useSignInTurnNow } from "./signInTurn";
import { useRespond } from "./useRespond";
import { usePageVisible } from "./usePageVisible";

const AFTER_MS = 1_500;
const RETRY_MS = 5_000;
/** The server takes at most this many ids in one call. */
const SEEN_MAX = 100;
/** Record lines shown before "Show N more reads". */
const SHOWN = 3;
/** A session name longer than this is cut in a held message's words, as the server cuts it, so what the Admin is shown is what the person is told. */
const NAME_CUT = 60;

const cut = (name: string): string => (name.length > NAME_CUT ? `${name.slice(0, NAME_CUT - 1)}…` : name);

/** What follows "Dana (an Admin) is " for a held message, as the server words it (`server/src/fleet/requestReads.ts`). */
export const heldDoing = (from: string, to: string): string => `reading a held message in your Podium conversation between ${cut(from)} and ${cut(to)}`;
/** The same for an agent's reason. */
export const reasonDoing = (from: string, level: "see" | "send", to: string): string => `reading why ${from} asks to ${level === "see" ? "see" : "send to"} ${to}`;

export interface RequestReads {
  /** Every record of an Admin reading the signed-in person's requests, newest first. */
  records: RequestReadRecord[];
  /** The lines of these records have been drawn: tells the server the person has seen them. */
  seen: (ids: string[]) => void;
}

const Ctx = createContext<RequestReads | null>(null);

/** Null outside the provider (History's page body, tests): nothing about these reads shows. */
export const useRequestReads = (): RequestReads | null => useContext(Ctx);

export function RequestReadsProvider({ rev, children }: { rev: number; children: ReactNode }) {
  const respond = useRespond();
  const api = respond?.api;
  const me = respond?.me;
  // A person only: the admin secret has no requests of its own.
  const person = me?.signedIn && me.name && me.name.toLowerCase() !== ADMIN.toLowerCase() ? me.name : null;
  const [records, setRecords] = useState<RequestReadRecord[]>([]);
  const [ahead, setAhead] = useState(0);
  const [tick, setTick] = useState(0);
  const [tries, setTries] = useState(0);
  const visible = usePageVisible();
  const missed = useRef(false);
  const sent = useRef(new Set<string>());
  // By the console's sign-in count, which tells people apart by id: two accounts can have had one name.
  const turn = useSignInTurnNow();
  useResetForSignIn(turn, () => {
    setRecords([]);
    setAhead(0);
    setTries(0);
  });
  useEffect(() => {
    setRecords([]);
    sent.current.clear();
  }, [person, turn]);
  useEffect(() => {
    if (person === null || !api?.requestReads) return;
    let live = true;
    api.requestReads().then(
      (d) => {
        if (!live) return;
        const ends = d.records.filter((r) => r.live).map((r) => r.until);
        setAhead(ends.length ? Math.max(Math.min(...ends) - d.serverTime, 0) + AFTER_MS : 0);
        setRecords(d.records);
        setTries(0);
      },
      (err: unknown) => {
        // A sign-in that has gone ends the notices; any other failure is tried again, so a reading is never hidden on a guess.
        if (!live) return;
        if (err instanceof RespondError && (err.status === 401 || err.status === 404)) setRecords([]);
        else setTries((n) => n + 1);
      },
    );
    return () => {
      live = false;
    };
  }, [person, api, rev, tick, turn]);
  // The earliest live read's end moves the read on: its Admin's pings have extended it, or it really ended.
  useEffect(() => {
    const delay = tries > 0 ? RETRY_MS : ahead;
    if (person === null || !delay) return;
    // A hidden page asks nothing; shown again, it asks at once for what its timer would have fetched.
    if (!visible) {
      missed.current = true;
      return;
    }
    if (missed.current) {
      missed.current = false;
      setTick((n) => n + 1);
      return;
    }
    const t = setTimeout(() => setTick((n) => n + 1), delay);
    return () => clearTimeout(t);
  }, [person, records, ahead, tries, visible]);
  const seen = useCallback(
    (ids: string[]) => {
      if (!api?.requestReadsSeen) return;
      const fresh = ids.filter((id) => !sent.current.has(id)).slice(0, SEEN_MAX);
      if (!fresh.length) return;
      fresh.forEach((id) => sent.current.add(id));
      api.requestReadsSeen(fresh).then(
        () => setRecords((all) => all.map((r) => (fresh.includes(r.id) ? { ...r, unseen: false } : r))),
        // Not seen after all: the next draw of the line says it again.
        () => fresh.forEach((id) => sent.current.delete(id)),
      );
    },
    [api],
  );
  const value = useMemo<RequestReads>(() => ({ records: person === null ? [] : records, seen }), [person, records, seen]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Tells the server the unseen records among these lines have been drawn, once the tab is in view. `within` is the block that holds the lines where a page can
 * keep it mounted but hidden (Chat's thread behind the list on a narrow screen): hidden lines are not drawn.
 */
export function useSeenLines(lines: readonly RequestReadRecord[], within?: { current: HTMLElement | null }): void {
  const reads = useRequestReads();
  const visible = usePageVisible();
  const unseen = lines.filter((r) => r.unseen && !r.live).map((r) => r.id).join(" ");
  const seen = reads?.seen;
  // After every draw, since showing a hidden block changes nothing this hook is given; `seen` sends each id once.
  useEffect(() => {
    if (visible && unseen && seen && within?.current?.checkVisibility?.() !== false) seen(unseen.split(" "));
  });
}

/** The records of the held messages of one conversation, named by its two sessions. */
export function useConversationReads(a: string | null, b: string | null): RequestReadRecord[] {
  const records = useRequestReads()?.records;
  return useMemo(() => (a && b && records ? records.filter((r) => r.sessions?.includes(a) && r.sessions.includes(b)) : []), [records, a, b]);
}

/** The line a read leaves: who, what and when, in local time. Never any of the words. */
export const requestRecordLine = (r: RequestReadRecord): string => `${adminWho(r.admin)} ${r.did} on ${onDay(r.startedAt)}.`;

/** The red notices of the reads going on now: one for each thing being read, naming every Admin who reads it. */
export function RequestReadingNotices({ records }: { records: readonly RequestReadRecord[] }) {
  const things = new Map<string, string[]>();
  // Oldest first, so the Admin who began is named first.
  for (const r of [...records].filter((r) => r.live).reverse()) {
    const names = things.get(r.doing) ?? [];
    if (!names.includes(r.admin)) names.push(r.admin);
    things.set(r.doing, names);
  }
  return (
    <>
      {[...things].map(([doing, names]) => {
        const one = names.length === 1;
        let who = `${adminWho(names[0])} is`;
        if (names.length === 2) who = `${names[0]} and ${names[1]} (Admins) are`;
        else if (names.length > 2) who = `${names[0]}, ${names[1]} and ${names.length - 2} more Admin${names.length === 3 ? "" : "s"} are`;
        return (
          <div key={doing} className="ch-nav ro crit" role="status" data-testid="request-read-notice">
            <ChEye />
            <span>
              <b>
                {who} {doing}.
              </b>{" "}
              Only you and Admins can open it. The notice clears about 30 seconds after {one ? `${names[0]} stops` : "they stop"}.
            </span>
          </div>
        );
      })}
    </>
  );
}

/**
 * The notices of these records: the live ones in red with no close button, then a line for each read that has ended, newest first, three before "Show N more
 * reads". A line's X hides it in this browser only; the record and the Admin log stay.
 */
export function RequestReadNotes({ records }: { records: readonly RequestReadRecord[] }) {
  const dismissed = useDismissed();
  const [all, setAll] = useState(false);
  const done = records.filter((r) => !r.live && !dismissed.has(`request|${r.id}`));
  const lines = all ? done : done.slice(0, SHOWN);
  useSeenLines(lines);
  if (!records.some((r) => r.live) && !lines.length) return null;
  const rest = done.length - lines.length;
  return (
    <div className="read-notes above" data-testid="request-read-notes">
      <RequestReadingNotices records={records} />
      {lines.map((r) => {
        const line = requestRecordLine(r);
        return (
          <div key={r.id} className="ch-nav ro" role="status" data-testid="request-read-record">
            <ChEye />
            <span>{line}</span>
            <button type="button" className="x" aria-label={`Close notice: ${line}`} onClick={() => dismissed.dismiss(`request|${r.id}`)}>
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          </div>
        );
      })}
      {rest > 0 && (
        <button type="button" className="btn sm ar-more" onClick={() => setAll(true)}>
          Show {rest} more {rest === 1 ? "read" : "reads"}
        </button>
      )}
    </div>
  );
}

/** The red "Admin reading" tag, in a top-bar button and on a request box. */
export function AdminReadingTag() {
  return (
    <span className="pm-conv ar-flag" data-testid="request-read-tag">
      <span className="sub">
        <span className="tag crit">
          <ChEye />
          <span>Admin reading</span>
        </span>
      </span>
    </span>
  );
}
