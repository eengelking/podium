// The open requests between a person's own reporters, on Admin > Reporters > a reporter (#1389, mockup/podium-admin-request-read.html). The list holds no words.
// Reading one is a separate, confirmed act: the person is told, the Admin sees a red notice while the words are on screen, and a ping every 15 seconds keeps
// the person's notice up. The words live only in this component's state, so whatever takes it off the page (leaving, the Admin lock) drops them. Every word a
// session wrote is a text node.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { usePersonLeft } from "../signInTurn";
import "../chat.css";
import { AdminError, type AdminApi, type Paged } from "./adminApi";
import { PAGE_SIZES, Pager } from "./Pager";
import { Panel, Section } from "./Page";
import { ago } from "./ReportersTab";
import { failText } from "./useList";
import { WarnIcon } from "./ReporterMessaging";
import { Blank } from "../components/Blank";
import { ChEye } from "../components/ChatIcons";
import { Modal } from "../components/Modal";
import { dropNotice, raiseNotice } from "../components/noticeStore";
import { QuotedText } from "../components/PeerRights";
import { rightWords, type PeerLevel } from "../peers";
import { heldDoing, reasonDoing } from "../requestReads";
import { useReadPingMs } from "../readPing";

const OFF = "orchestrator messaging is off";
/** The Admin's own "Stopped reading" notice, which a lock of Admin takes away. */
export const STOPPED_NOTICE_ID = "stopped-reading";
/** It never stays longer than Admin takes to lock by itself (`ADMIN_IDLE_MS` on the server): that lock can fall with no Admin page open to see it. */
const STOPPED_LIFE_MS = 10 * 60_000;

/** A request as the Admin's list gives it: who and what, never its words. */
export interface AdminRequestRow {
  id: string;
  kind: "message" | "access" | "proposal";
  at: number;
  from: { machine: string; name: string | null };
  to: { machine: string; name: string | null };
  fromKey: string;
  toKey: string;
  level: PeerLevel | null;
  by: string;
  hasWords: boolean;
}

/** Why messaging left the page: at the confirmation, while words were on screen, or on an Admin's own request. */
export type SwitchedOff = "confirm" | "reading" | "own";

export const switchedOffWords = (why: SwitchedOff, owner: string): string => {
  if (why === "reading") return `Orchestrator messaging was switched off while you were reading. The words were cleared and the read has ended. It stays recorded, and ${owner} still gets the line saying you read it.`;
  if (why === "own") return "Orchestrator messaging was switched off, so this was not read.";
  return `Orchestrator messaging was switched off, so this was not read. Nothing was recorded, and ${owner} was not told.`;
};

const goneBefore = (owner: string) => `That request is no longer waiting: it was answered or removed before you read it. Nothing was read, and ${owner} was not told.`;
const GONE_OWN = "That request is no longer waiting: it was answered or removed.";
const goneDuring = (owner: string) => `That request was answered or removed while you were reading, so its words are no longer shown. ${owner} still gets the line saying you read it.`;
const lapsed = (owner: string) => `The read ended because Podium did not hear from this page for more than 30 seconds, so the words were cleared. It stays recorded, and ${owner} still gets the line saying you read it.`;

/** A plain note that something cannot be done: ink text in a panel, not an error. */
export function PlainNote({ children }: { children: ReactNode }) {
  return (
    <div className="srow" role="status">
      <span>{children}</span>
    </div>
  );
}

const TITLES = { message: "Held message", access: "Access request", proposal: "Admin proposal" } as const;
const nameOf = (end: AdminRequestRow["from"]) => end.name ?? "an orchestrator";
const nounOf = (r: AdminRequestRow) => (r.kind === "message" ? "message" : "reason");

function RowWords({ r, when }: { r: AdminRequestRow; when: string }) {
  if (r.kind === "message") {
    return (
      <>
        From <b>{nameOf(r.from)}</b> on {r.from.machine} to <b>{nameOf(r.to)}</b> on {r.to.machine}. Sent {when}.
      </>
    );
  }
  if (r.kind === "access") {
    return (
      <>
        <b>{r.by}</b> on {r.from.machine} asks to {r.level === "see" ? "see" : "send to"} <b>{r.to.machine}</b>. Asked {when}.{r.hasWords ? "" : " It gave no reason."}
      </>
    );
  }
  const [w, tail] = rightWords(r.level ?? "see");
  return (
    <>
      An Admin proposes that <b>{r.from.machine}</b> {w} <b>{r.to.machine}</b>
      {tail}. Proposed {when}. It holds no words, so there is nothing to read.
    </>
  );
}

const CHANGED_OWN = "Who is signed in changed, so the words were cleared.";
const changed = (owner: string) => `Who is signed in changed, so the words were cleared and the read has ended. It stays recorded, and ${owner} still gets the line saying they were read.`;

/** The words on screen: the row they came from (it can leave the page of the list while it is read), and whether they are the Admin's own. */
interface Open {
  row: AdminRequestRow;
  text: string;
  own: boolean;
}

export interface RequestsProps {
  api: AdminApi;
  reporterKey: string;
  owner: string;
  /** The reporter is the signed-in Administrator's own, by person id: words are shown with no confirmation and no notice. */
  own: boolean;
  /** The name the person will be told. */
  viewer: string;
  requests: Paged<AdminRequestRow>;
  /** The server's clock at the reporter's read, to say how long ago. */
  now: number;
  onPage: (page: number) => void;
  onSize: (size: number) => void;
  onReload: () => void;
  onLocked: () => void;
  onSwitchedOff: (why: SwitchedOff) => void;
  /** Words of someone else's request are, or are no longer, on screen: the lock screen says they were cleared. */
  onWords?: (open: boolean) => void;
}

export function ReporterRequests(props: RequestsProps) {
  const { api, reporterKey, owner, own, requests, now, onWords } = props;
  const [asking, setAsking] = useState<AdminRequestRow | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");
  const [focusId, setFocusId] = useState<{ id: string } | null>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  // Counts the reads asked for and ended, so an answer that comes after the Admin has moved on is not drawn.
  const turn = useRef(0);
  const pending = useRef(false);
  // The same, for drawing: while a read is out every button that starts one is disabled, so no confirmed read is dropped.
  const [busy, setBusy] = useState(false);
  // The callbacks as they are now, for the timers and the answers that come later.
  const latest = useRef(props);
  latest.current = props;
  const base = `/reporters/${encodeURIComponent(reporterKey)}/peers/requests`;

  useEffect(() => () => void turn.current++, []);
  useEffect(() => {
    if (focusId) document.getElementById(focusId.id)?.focus();
  }, [focusId]);

  const close = useCallback(() => {
    turn.current++;
    setOpen(null);
  }, []);
  /** The read ended for a reason the Admin did not choose: the words go and a plain note says why. */
  const ended = useCallback(
    (why: string) => {
      close();
      setNote(why);
    },
    [close],
  );

  const read = async (row: AdminRequestRow) => {
    // Every call is a read of its own that the person is told of, so a second press does not make a second one.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    close();
    const at = turn.current;
    try {
      const r = await api<{ own: boolean; text: string }>("POST", `${base}/${encodeURIComponent(row.id)}/read`);
      if (at !== turn.current) return;
      setOpen({ row, text: r.text, own: r.own });
      if (!r.own) setFocusId({ id: "ar-words" });
    } catch (e) {
      if (at !== turn.current) return;
      const status = e instanceof AdminError ? e.status : null;
      const why = failText(e);
      if (status === 401) latest.current.onLocked();
      else if (status === 403 && why === OFF) latest.current.onSwitchedOff(own ? "own" : "confirm");
      else if (status === 410 || (status === 404 && why === "no such request")) {
        setNote(own ? GONE_OWN : goneBefore(owner));
        latest.current.onReload();
      } else setErr(`Could not read it: ${why}.${status === null ? " Try again." : " Nothing was read."}`);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  // The console's signed-in person left (#1547): whoever is at the page now did not ask for the words. They go as "Stop reading" takes them, the record of the
  // read stays, nothing is read again, and an answer still out is not drawn.
  const [left, setLeft] = useState(0);
  usePersonLeft(() => {
    setAsking(null);
    setOpen(null);
    if (open) setNote(open.own ? CHANGED_OWN : changed(owner));
    setLeft((n) => n + 1);
  });
  useLayoutEffect(() => {
    if (left) turn.current++;
  }, [left]);

  // While someone else's words are on screen the page says so every 15 seconds (`useReadPingMs`). It also says so when the tab comes back, and ends the read itself
  // when the server has not heard it for 30 seconds (twice the ping): by then the person's notice has cleared, so the words must not stay.
  const reading = open && !open.own ? open : null;
  const every = useReadPingMs();
  useEffect(() => {
    if (!reading) return;
    let live = true;
    const tooLate = () => ended(lapsed(owner));
    // A read counts as live this long after the last ping the server took, so a page that cannot say so for longer has no read.
    const lapseMs = 2 * every;
    let lapse = setTimeout(tooLate, lapseMs);
    const ping = async () => {
      try {
        await api("POST", `${base}/${encodeURIComponent(reading.row.id)}/reading`);
        if (!live) return;
        clearTimeout(lapse);
        lapse = setTimeout(tooLate, lapseMs);
      } catch (e) {
        if (!live || !(e instanceof AdminError)) return;
        if (e.status === 401) {
          // Said first, so the lock screen knows words were on screen; then they are dropped here, whether or not the page is taken down.
          latest.current.onLocked();
          close();
        } else if (e.status === 403 && e.message === OFF) {
          close();
          latest.current.onSwitchedOff("reading");
        } else if (e.status === 404 || e.status === 410) {
          ended(goneDuring(owner));
          latest.current.onReload();
        } else if (e.status === 409) tooLate();
        // Anything else is tried again at the next ping, until the 30 seconds are up.
      }
    };
    // This ping is a keep-alive, so it is deliberately sent whether the page is hidden or not (spec 08-01): the words are still on screen to this Admin.
    const timer = setInterval(() => void ping(), every);
    const shown = () => {
      if (document.visibilityState !== "hidden") void ping();
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      live = false;
      clearTimeout(lapse);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", shown);
    };
  }, [reading, api, base, owner, close, ended, every]);
  useEffect(() => {
    if (!reading) return;
    onWords?.(true);
    return () => onWords?.(false);
  }, [reading, onWords]);

  const ask = (row: AdminRequestRow) => {
    if (pending.current) return;
    dropNotice(STOPPED_NOTICE_ID);
    setNote("");
    setErr("");
    if (own) void read(row);
    else setAsking(row);
  };
  const cancel = () => {
    if (asking) setFocusId({ id: `ar-ask-${asking.id}` });
    setAsking(null);
  };
  const confirm = () => {
    const row = asking;
    cancel();
    if (row) void read(row);
  };
  const stop = () => {
    const id = open?.row.id;
    close();
    // A notice in the lower-right corner (#1506) that outlives this page, until it goes after its wait (#1683), its X, Admin locking or a change of who is signed in (#1547).
    raiseNotice(
      {
        id: STOPPED_NOTICE_ID,
        severity: "info",
        name: "Stopped reading",
        onClose: () => dropNotice(STOPPED_NOTICE_ID),
        body: (
          <>
            <b>Stopped reading</b> {owner} gets a line for this read. Reading it again tells {owner} again.
          </>
        ),
      },
      STOPPED_LIFE_MS,
    );
    setFocusId({ id: `ar-ask-${id}` });
  };
  const turnPage = (go: () => void) => {
    close();
    go();
  };

  // Requests answered or withdrawn under the reader can leave the page they are on empty: step back to the last one.
  useEffect(() => {
    const last = Math.ceil(requests.total / requests.pageSize);
    if (requests.rows.length === 0 && requests.total > 0 && requests.page > last) props.onPage(last);
  }, [requests]);

  // The request being read stays in view, though newer ones may have pushed it to the next page.
  const rows = reading && !requests.rows.some((r) => r.id === reading.row.id) ? [reading.row, ...requests.rows] : requests.rows;
  const stopButton = (
    <button type="button" className="btn sm" onClick={stop}>
      Stop reading
    </button>
  );
  const row = (r: AdminRequestRow) => {
    const shown = open?.row.id === r.id ? open : null;
    const when = ago(now, r.at);
    const about = `from ${nameOf(r.from)}, ${r.kind === "message" ? "sent" : "asked"} ${when}`;
    let button: ReactNode = null;
    if (r.hasWords && own) {
      const label = `${shown ? "Hide" : "Show"} ${nounOf(r)}`;
      button = (
        <button type="button" className="btn sm" id={`ar-ask-${r.id}`} aria-expanded={!!shown} aria-disabled={busy || undefined} aria-label={`${label} ${about}`} onClick={() => (shown ? close() : ask(r))}>
          {label}
        </button>
      );
    } else if (r.hasWords && !shown) {
      const label = `Read ${nounOf(r)}…`;
      button = (
        <button type="button" className="btn sm" id={`ar-ask-${r.id}`} aria-haspopup="dialog" aria-disabled={busy || undefined} aria-label={`${label} ${about}`} onClick={() => ask(r)}>
          {label}
        </button>
      );
    }
    return (
      <div key={r.id} className="srow ar-req" data-testid="admin-request">
        <div className="setname">
          <b>{TITLES[r.kind]}</b>
          <p className="hint ink2">
            <RowWords r={r} when={when} />
          </p>
        </div>
        {button}
        {shown && (
          <div className="ar-words">
            <p className="hint" id={`ar-l-${r.id}`}>
              {r.kind === "message" ? "The message" : "Its reason, in its own words"}, {shown.text.length.toLocaleString("en-US")} {shown.text.length === 1 ? "character" : "characters"}.{shown.own ? "" : ` Only ${owner} can answer the request.`}
            </p>
            <QuotedText text={shown.text} className="ar-scroll" id="ar-words" labelledBy={`ar-l-${r.id}`} />
            {!shown.own && <div>{stopButton}</div>}
          </div>
        )}
      </div>
    );
  };

  const who = own ? "you" : owner;
  return (
    <Section
      id="ar-req-h"
      title={`Requests waiting for ${who}`}
      help={own ? "Open requests between your own reporters. Answer them on My reporters." : `Open requests between ${owner}'s own reporters. Their words are not shown until you choose to read one, and ${owner} is told every time you do.`}
    >
      {reading && (
        <div className="read-notes above">
          <div className="ch-nav ro crit" role="status" data-testid="admin-request-banner">
            <ChEye />
            <span>
              <b>{reading.row.kind === "message" ? `Reading a held message of ${owner}'s` : `Reading an agent's reason to ${owner}`} as an Admin.</b> {owner} is told. Their notice clears about 30 seconds after you stop.
            </span>
            {stopButton}
          </div>
        </div>
      )}
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {rows.length > 0 ? (
        <Panel>
          {note && <PlainNote>{note}</PlainNote>}
          {rows.map(row)}
          <Pager id="ar" page={requests.page} pageSize={requests.pageSize} total={requests.total} onPage={(n) => (requests.total > PAGE_SIZES[0]! ? turnPage(() => props.onPage(n)) : props.onPage(n))} onSize={(n) => turnPage(() => props.onSize(n))} />
        </Panel>
      ) : (
        <>
          {note && (
            <Panel>
              <PlainNote>{note}</PlainNote>
            </Panel>
          )}
          <Blank title={`No requests between ${own ? "your" : `${owner}'s`} reporters`}>
            A held message, an access request or an Admin proposal between {own ? "your" : `${owner}'s`} own reporters shows here until {own ? "you answer" : `${owner} answers`} it. Messages a person sends to {own ? "your" : `${owner}'s`} agents are not listed here.
          </Blank>
        </>
      )}
      {asking && <Confirm r={asking} owner={owner} viewer={props.viewer} second={!!reading} cancelRef={cancelBtn} onCancel={cancel} onConfirm={confirm} />}
    </Section>
  );
}

/** Before anything is read: what the person will be told, in the words they will get, with Cancel first and focused. */
function Confirm(props: { r: AdminRequestRow; owner: string; viewer: string; second: boolean; cancelRef: { current: HTMLButtonElement | null }; onCancel: () => void; onConfirm: () => void }) {
  const { r, owner } = props;
  const message = r.kind === "message";
  const from = r.from.name ?? r.from.machine;
  const doing = message ? heldDoing(from, r.to.name ?? r.to.machine) : reasonDoing(from, r.level === "see" ? "see" : "send", r.to.machine);
  const line = <b>{`${props.viewer} (an Admin) is ${doing}.`}</b>;
  return (
    <Modal titleId="ar-dlg-t" title={`Read this ${message ? "held message" : "reason"}?`} className="sm" wrapClass="adminv" describedBy="ar-dlg-d" initialFocus={props.cancelRef} onClose={props.onCancel}>
      <div className="sbody">
        <div className="callout ar-ask">
          <WarnIcon />
          <p id="ar-dlg-d">
            {message ? `This is a message between ${owner}'s own agents.` : `This is what one of ${owner}'s agents wrote to ${owner}.`} <b>{owner} is told that you read it, every time you read it.</b> The Admin log records your name, {owner}'s and the time, never the text.
          </p>
        </div>
        {props.second && (
          <p className="hint ink2 ar-gap">
            <b>Reading this ends the read you have open now,</b> and its words are cleared.
          </p>
        )}
        <h3 className="ar-h3">What they see</h3>
        <div className="ar-box">
          <dl className="kv">
            <div className="kvrow">
              <dt>In the console</dt>
              <dd>
                A red notice while you read, on My reporters{message ? " and on that conversation" : ""}, and a marker on My reporters from other pages: {line} A line stays afterward, with no {nounOf(r)} text.
              </dd>
            </div>
            <div className="kvrow">
              <dt>In their session</dt>
              <dd>podium-reporter shows them, in every session of theirs: {line} The agent never gets this.</dd>
            </div>
            <div className="kvrow">
              <dt>If they are away</dt>
              <dd>It waits up to 90 days for them to see it: on My reporters, and in their next session with the date and time.</dd>
            </div>
          </dl>
        </div>
        <p className="hint ar-gap">The read ends when you press Stop reading, leave this page or close the tab, when Admin locks or messaging is switched off, or when you read another request.</p>
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button type="button" className="btn" ref={props.cancelRef} onClick={props.onCancel}>
          Cancel
        </button>
        <button type="button" className="btn pri" onClick={props.onConfirm}>
          Read and tell {owner}
        </button>
      </div>
    </Modal>
  );
}
