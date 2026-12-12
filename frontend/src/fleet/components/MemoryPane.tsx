import { useEffect, useState } from "react";
import "../admin/admin.css";
import { PAGE_SIZES, Pager } from "../admin/Pager";
import { hashOf } from "../memoriesView";
import { memoryQueriesApi, RespondError, type MemoryQueriesRead, type MemoryQueryRow } from "../respondApi";
import { ownsSession } from "../respond";
import type { SessionView } from "../types";
import { useNow } from "../useNow";
import { usePageVisible } from "../usePageVisible";
import { useRespond } from "../useRespond";
import { FeedStatus } from "./ActivityFeed";

// The Memory tab of the Activity window (#1428, SPEC 13.8 and 13.13, mockup/podium-memory-notices.html view 1): the memory searches this session made for its owner, newest first, 25, 50 or 100 to a page, each with the
// memories that came back. Only the session's owner reads it. Anyone else is told so and nothing is asked of the server, so an Admin's browser never requests a person's queries and there is nothing to tell. The text of a
// query is the person's own words and is drawn as text only. It is asked again on the Activity window's own interval while the tab is open and the page visible, so a new search shows without a refresh.

/** A query this long is cut to three lines until "Show all" is pressed. */
const LONG = 220;

const when = (t: number): string => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "Today", "Yesterday" or "20 Nov": the heading a day's searches sit under. */
function dayOf(t: number, now: number): string {
  const d = new Date(t);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const gap = Math.round((day(new Date(now)) - day(d)) / 86_400_000);
  if (gap <= 0) return "Today";
  if (gap === 1) return "Yesterday";
  return `${d.getDate()} ${d.toLocaleString("en-US", { month: "short" })}`;
}

export type FetchQueries = (sessionId: string, page: number, pageSize: number) => Promise<MemoryQueriesRead>;

/** The person's searches of the session, asked again every `every` seconds while `on` and the page is visible. `at` is when the last answer came. */
function useQueries(sessionId: string, on: boolean, every: number, page: number, size: number, fetchQueries: FetchQueries) {
  const [data, setData] = useState<MemoryQueriesRead | null>(null);
  const [failed, setFailed] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const visible = usePageVisible();
  useEffect(() => {
    if (!on || !visible) return;
    let live = true;
    const load = async () => {
      try {
        const d = await fetchQueries(sessionId, page, size);
        if (!live) return;
        setData(d);
        setFailed(false);
        setAt(Date.now());
      } catch (err) {
        if (live) setFailed(!(err instanceof RespondError) || err.status >= 500 || err.status === 0);
      }
    };
    void load();
    const timer = setInterval(() => void load(), every * 1000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [sessionId, on, visible, every, page, size, fetchQueries]);
  return { data, failed, at };
}

function QueryRow(props: { q: MemoryQueryRow; open: boolean; onOpen: () => void }) {
  const { q } = props;
  const long = q.text.length > LONG;
  const cut = long && !props.open;
  const n = q.memories.length + q.gone;
  return (
    <li className="txt">
      <span className="at">{when(q.t)}</span>
      <span className="body">
        <div className={cut ? "mq-text mq-cut" : "mq-text"}>{q.text}</div>
        {long && (
          <button type="button" className="mq-all" aria-expanded={!cut} onClick={props.onOpen}>
            {cut ? "Show all" : "Show less"}
          </button>
        )}
        <div className="mq-back">
          {n === 0 ? (
            <span>No memory came back.</span>
          ) : (
            <>
              <span>Came back:</span>
              {q.memories.map((m) => (
                <a key={m.id} className="mq-mem" href={hashOf({ view: "memory", id: m.id })}>
                  {m.name}
                </a>
              ))}
              {q.gone > 0 && <span>{q.memories.length > 0 ? `and ${q.gone === 1 ? "1 memory" : `${q.gone} memories`} you can no longer read` : `${q.gone === 1 ? "1 memory" : `${q.gone} memories`} you can no longer read`}</span>}
            </>
          )}
        </div>
      </span>
    </li>
  );
}

/**
 * The tab's body. `every` is the Activity window's interval in seconds. `fetchQueries` is the route's call, left to a test to replace.
 */
export function MemoryPane(props: { s: Pick<SessionView, "id" | "owner" | "ownerId">; every: number; fetchQueries?: FetchQueries }) {
  const { s } = props;
  const respond = useRespond();
  const me = respond?.me ?? null;
  const owns = ownsSession(s, me);
  const fetchQueries = props.fetchQueries ?? memoryQueriesApi.list;
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const { data, failed, at } = useQueries(s.id, owns, props.every, page, size, fetchQueries);
  const now = useNow();
  const owner = s.owner ?? "its owner";
  // Searches removed under the reader (the 30-day sweep) can leave the page they are on empty: step back to the last one.
  const last = data ? Math.max(1, Math.ceil(data.total / size)) : 1;
  useEffect(() => {
    if (data && data.rows.length === 0 && data.total > 0 && page > last) setPage(last);
  }, [data, page, last]);

  if (!owns) {
    const text = !me?.signedIn
      ? `Sign in to read the memory searches of this session. Only ${owner} can read them.`
      : me.admin
        ? `Only ${owner} can read the memory searches of this session. An Admin cannot. Nothing was read.`
        : `Only ${owner} can read the memory searches of this session. If that is you, sign in as ${owner}.`;
    return (
      <>
        <ol className="feed mq" aria-label="Memory searches">
          <li className="empty">{text}</li>
        </ol>
        <FeedStatus count="Nothing to show" when="Not shown" />
      </>
    );
  }

  const total = data?.total ?? 0;
  const rows = data?.rows ?? [];
  let day = "";
  const items = rows.flatMap((q) => {
    const d = dayOf(q.t, now);
    const head = d === day ? [] : [<li key={`day-${q.id}`} className="mq-day">{d}</li>];
    day = d;
    return [...head, <QueryRow key={q.id} q={q} open={opened.has(q.id)} onOpen={() => setOpened((o) => (o.has(q.id) ? new Set([...o].filter((x) => x !== q.id)) : new Set(o).add(q.id)))} />];
  });
  const empty = data === null ? (failed ? "Could not reach the server, retrying." : "Reading your memory searches.") : "No memory searches yet. In memory mode every prompt you submit is searched, and an agent can search in either mode.";
  const ago = at === null ? null : Math.max(0, Math.round((now - at) / 1000));
  return (
    <>
      <div className="feedwrap">
        <ol className="feed mq" aria-label="Memory searches, newest first" tabIndex={0} /* NOSONAR S6845: a focusable scroll region, by design */>
          {rows.length === 0 ? <li className="empty">{empty}</li> : items}
        </ol>
      </div>
      <FeedStatus
        count={data === null ? "Reading" : `${total} ${total === 1 ? "search" : "searches"} kept`}
        when={failed ? "Could not reach the server, retrying" : ago === null ? "Starting" : `Updated ${ago}s ago`}
      />
      {total > PAGE_SIZES[0]! && (
        <div className="adminv mq-pagerwrap">
          <Pager
            id="mq"
            page={page}
            pageSize={size}
            total={total}
            onPage={setPage}
            onSize={(n) => {
              setSize(n);
              setPage(1);
            }}
          />
        </div>
      )}
      <div className="feedfoot">
        <span>Only you can read these. Kept 30 days, then removed. No server log holds the text.</span>
      </div>
    </>
  );
}
