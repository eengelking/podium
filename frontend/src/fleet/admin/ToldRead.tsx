// The told reads of Admin > Memories (#1403, SPEC 13.8, PROJECT.md "An Admin Never Reads in Silence", mockup/podium-admin-memories.html "told reads"): a read of a person's memories, or of a project's the Admin is not a
// member of, is refused with a 409 `confirm` until the Admin has said yes to who will be told and what they see. `useTold` makes that read: it asks, shows the confirmation the server's words build, asks again with
// `confirm=1`, and while the page is open pings the server every 15 seconds so the people keep seeing it is being read. A member Admin reads as a maintainer: the server asks nothing and tells no one.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChEye } from "../components/ChatIcons";
import { IconWarn } from "../components/Icons";
import { Modal } from "../components/Modal";
import { dropNotice, raiseNotice } from "../components/noticeStore";
import { useReadPingMs } from "../readPing";
import { AdminError, type AdminApi } from "./adminApi";
import { confirmOf, toldNames, type AlsoConfirm, type ReadConfirm } from "./brainAdmin";

export interface Told<T> {
  data: T | null;
  /** The server's own words for a refusal, or null. */
  error: string | null;
  /** The confirmation to show before the read is made, or null. */
  need: ReadConfirm | null;
  /** The Admin said yes: ask again with `confirm=1`. */
  confirm: () => void;
  reload: () => void;
}

/**
 * One told read of `path`. `confirmed` starts it with `confirm=1` for a read already open (the next page of the same list); once the Admin says yes every later request of this page carries it. `keepAlive`
 * is called every 15 seconds while the read is open, and never for a read nobody is told of (`quiet`).
 */
export function useTold<T>(api: AdminApi, path: string | null, onLocked: () => void, opts: { confirmed?: boolean; quiet?: (d: T) => boolean; keepAlive?: () => Promise<unknown> } = {}): Told<T> {
  const [ok, setOk] = useState(opts.confirmed ?? false);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [need, setNeed] = useState<ReadConfirm | null>(null);
  const [tick, setTick] = useState(0);
  const lock = useRef(onLocked);
  lock.current = onLocked;
  const ping = useRef(opts.keepAlive);
  ping.current = opts.keepAlive;
  useEffect(() => {
    if (path === null) return;
    let live = true;
    const url = ok ? `${path}${path.includes("?") ? "&" : "?"}confirm=1` : path;
    api<T>("GET", url).then(
      (d) => {
        if (!live) return;
        setData(d);
        setNeed(null);
        setError(null);
      },
      (e: unknown) => {
        if (!live) return;
        const c = confirmOf(e);
        if (c) return setNeed(c);
        if (e instanceof AdminError && e.status === 401) return lock.current();
        setError(e instanceof Error ? e.message : "could not read");
      },
    );
    return () => {
      live = false;
    };
  }, [api, path, ok, tick]);
  const quiet = data !== null && (opts.quiet?.(data) ?? false);
  const open = data !== null && !quiet;
  const every = useReadPingMs();
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => {
      // The page asks by itself: a failed ping is not an error, and the next one tries again.
      ping.current?.().catch(() => undefined);
    }, every);
    return () => clearInterval(id);
  }, [open, every]);
  return { data, error, need, confirm: () => setOk(true), reload: () => setTick((n) => n + 1) };
}

/** The sentence about who is told, for the confirmation: the people by name, or that no one else is on it. */
export function toldSentence(c: Pick<ReadConfirm, "who" | "empty">, what: string): string {
  if (c.who.names.length === 0) return "Nobody else is on this project to tell. The Admin log still records it.";
  const names = toldNames(c.who);
  const many = c.who.names.length + c.who.more > 1;
  return `${names}${c.empty ? " (no maintainer, so its members and the other Admins)" : ""} ${many ? "are" : "is"} told ${what}.`;
}

/** Who else a read tells, since the memory links to one of theirs and its name is shown (#1850): a sentence each, for the confirmation. */
export function AlsoSentences({ also }: { also: readonly AlsoConfirm[] }) {
  return also.map((a) => {
    const many = a.who.names.length + a.who.more > 1;
    const memory = `It links to a memory of ${a.scope === "person" ? `${a.whose}'s` : a.whose}`;
    if (a.who.names.length === 0) return <Fragment key={`${a.scope}:${a.whose}`}> {memory}. Nobody else is on that project to tell.</Fragment>;
    return (
      <Fragment key={`${a.scope}:${a.whose}`}>
        {" "}
        {memory}, so{" "}
        <b>
          {toldNames(a.who)}
          {a.empty ? " (no maintainer, so its members and the other Admins)" : ""} {many ? "are" : "is"} told
        </b>{" "}
        that you saw its name.
      </Fragment>
    );
  });
}

/** The confirmation before a told read: who is told, what they see in the console and in the reporter, and what the Admin log keeps. */
export function ConfirmReadDialog(props: { id: string; title: ReactNode; text: ReactNode; confirm: ReadConfirm; yes: string; /** What the record line never holds: "memory text" unless the read is of something else, such as "request text". */ noun?: string; /** The project-requests board draws Cancel first, at the right; the Admin board draws the answer first. */ cancelFirst?: boolean; onYes: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const c = props.confirm;
  // Everyone told, with the words each sees: the opened memory's own people, unless that read tells no one, then each owner of a linked name (#1850).
  const groups = [...(c.quiet ? [] : [c]), ...(c.also ?? []).filter((a) => a.who.names.length > 0)];
  const one = groups.length === 1 ? groups[0]! : null;
  const record = `A record line stays afterward, with no ${props.noun ?? "memory text"}.`;
  const later = "they see it the next time they open the console or start a session.";
  const no = (
    <button ref={cancel} type="button" className="btn" onClick={props.onClose}>
      Cancel
    </button>
  );
  return (
    <Modal titleId={props.id} title={props.title} onClose={props.onClose} className="sm sg-adm" role="alertdialog" describedBy={`${props.id}-d`} initialFocus={cancel}>
      <div className="sbody">
        <div className="callout mm-ask" id={`${props.id}-d`}>
          <IconWarn className="wicon" />
          <p>{props.text}</p>
        </div>
        <h3 className="mm-h3">What they see</h3>
        <div className="mm-quote" data-testid="read-confirm-see">
          <dl className="kv">
            <div className="kvrow">
              <dt>In the console</dt>
              {one ? (
                <dd>
                  A red notice while you read: <b>{one.console}</b> {record}
                </dd>
              ) : (
                <dd>
                  A red notice while you read.
                  {groups.map((g) => (
                    <Fragment key={g.console + toldNames(g.who)}>
                      {" "}
                      {toldNames(g.who)}: <b>{g.console}</b>
                    </Fragment>
                  ))}{" "}
                  {record}
                </dd>
              )}
            </div>
            <div className="kvrow">
              <dt>In their session</dt>
              <dd>
                <code>podium-reporter</code>{" "}
                {one ? (
                  <>
                    shows them: <b>{one.reporter}</b> The agent never gets this message.
                    {one.sessions > 0 && ` ${one.sessions === 1 ? "1 live session shows" : `${one.sessions} live sessions show`} it now.`}
                  </>
                ) : (
                  "shows each of them the same words. The agent never gets this message."
                )}
              </dd>
            </div>
            <div className="kvrow">
              <dt>With no session</dt>
              <dd>{one?.noSession ? `None of them has a session open now, so ${later}` : `${later[0]!.toUpperCase()}${later.slice(1)}`}</dd>
            </div>
          </dl>
        </div>
      </div>
      <div className="sfoot">
        {props.cancelFirst && (
          <>
            <span className="grow" />
            {no}
          </>
        )}
        <button type="button" className="btn pri" data-testid="read-confirm-yes" onClick={props.onYes}>
          {props.yes}
        </button>
        {!props.cancelFirst && no}
      </div>
    </Modal>
  );
}

/** The Admin's own red line while a told read is open: who is told and for how long, and a way to stop reading. */
export function ReadBanner({ words, who, onStop }: { words: string; who: string; onStop: () => void }) {
  return (
    <div className="read-notes above" data-testid="read-banner">
      <div className="ch-nav ro crit" role="status">
        <ChEye />
        <span>
          <b>{words}</b> {who}
        </span>
        <button type="button" className="btn sm" onClick={onStop}>
          Stop reading
        </button>
      </div>
    </div>
  );
}

/** What the page says while the read is waiting on the Admin's yes, and when the server refused it. */
export function ReadWaiting({ told, onBack, what }: { told: Told<unknown>; onBack: () => void; what: string }) {
  if (told.error)
    return (
      <>
        <div className="err" role="alert" data-testid="read-error">
          {told.error}
        </div>
        <div className="row2">
          <button type="button" className="btn" onClick={onBack}>
            Back
          </button>
        </div>
      </>
    );
  if (told.need) return <div className="empty">Waiting for your answer to open {what}.</div>;
  return <div className="empty">Loading…</div>;
}

/** A confirmation of what an Admin did never stays longer than Admin takes to lock by itself (`ADMIN_IDLE_MS` on the server), seen or not. */
const DONE_LIFE_MS = 10 * 60_000;

const DONE_IDS = new Set<string>();

/** Takes away every confirmation `sayDone` raised: it can name a memory or a person, so Admin locking ends it. */
export function dropDone(): void {
  for (const id of DONE_IDS) dropNotice(id);
  DONE_IDS.clear();
}

/** The corner's confirmation of a stopped read or a delete (#1506): it goes by itself once seen (#1683), though the page that raised it goes. */
export function sayDone(id: string, title: string, text: string): void {
  DONE_IDS.add(id);
  raiseNotice({ id, severity: "info", name: title, reply: true, onClose: () => dropNotice(id), body: <><b>{title}</b> {text}</> }, DONE_LIFE_MS);
}

/**
 * The corner's word after a purge (#1683): the Admin still has to rotate the secret, so it stays until its X. It has no life: it holds no memory's name or text, so Admin locking need not take it away, and a
 * change of who is signed in does. Each purge has its own.
 */
export function sayPurged(people: string): void {
  const id = `memory-purged-${Date.now()}`;
  const title = "Purged. Now rotate the secret";
  raiseNotice({ id, severity: "info", name: title, reply: true, keeps: true, onClose: () => dropNotice(id), body: <><b>{title}</b> Every copy Podium holds is gone.{people}</> });
}
