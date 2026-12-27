import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type JSX } from "react";
import { fmtCount, fmtDay } from "../format";
import { isShellTool } from "../harness";
import { useHarness } from "../harnessContext";
import { reporterBelow } from "../logic";
import { BackgroundPane } from "./BackgroundList";
import { ActivityTabs, type ActivityTab } from "./ActivityTabs";
import type { ActivityEntryView, SessionView } from "../types";
import { EVERY_CHOICES, readEvery, useActivityFeed, writeEvery, type FeedEntry, type FeedState, type FetchActivity, type FetchHistory } from "../useActivityFeed";
import { ActivityOutputFlag, BashRow, LINE_CUT, missingOutput, Redacted, useRowAnchor, type RowAnchor } from "./BashRow";
import { Modal } from "./Modal";
import { useRespond } from "../useRespond";
import { nameKey, ownsSession } from "../respond";
import { useReadingPing } from "../sessionReads";
import { DESKTOP_OPTIONS, OPENCODE_RESTART, OPENCODE_SETTINGS_FILE, OPTION_CMD, optionVariable } from "../pluginOptions";
import { reporterVersionLabel } from "../versionLabel";

// The Activity section of the agent and orchestrator panels (#118, mockup/podium-agent-feed.html): the loop's recent
// tool calls and the text it writes, newest at the bottom, fetched on the viewer's interval while the panel is open.
// Expand opens the same feed in the console's modal. Entries are reported text and are drawn as text nodes only.
// When the Admin has turned the feed off (Admin > Settings > Feature flags, mockup/podium-feature-flags.html) the section
// says so instead, ahead of any note about the reporter, and keeps checking so it comes back when the flag is on again.

export const ACTIVITY_REPORTER_MINOR = 13;
const UPDATE = "Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins in that session.";

export const ICON_TOOL = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="m3 4 4 4-4 4M8.5 12.5H13" />
  </svg>
);
export const ICON_TEXT = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M3 4.5h10M3 8h10M3 11.5h6" />
  </svg>
);
export const ICON_REASONING = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <circle cx="8" cy="7" r="4.5" />
    <path d="M6 13.5h4" />
  </svg>
);
const ICON_EXPAND = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
    <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
  </svg>
);
export const ICON_YOU = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <circle cx="8" cy="5.5" r="2.7" />
    <path d="M2.8 13.5c.7-2.6 2.8-4 5.2-4s4.5 1.4 5.2 4" />
  </svg>
);
const KIND: Record<ActivityEntryView["kind"], { label: string; icon: JSX.Element; cls: string }> = {
  tool: { label: "Tool call", icon: ICON_TOOL, cls: "tool" },
  text: { label: "Text", icon: ICON_TEXT, cls: "txt" },
  reasoning: { label: "Reasoning", icon: ICON_REASONING, cls: "txt" },
  podium: { label: "Sent from Podium", icon: ICON_YOU, cls: "you" },
};

/** The note shown in the panel, and in its modal, while the Admin has the feed turned off. */
export function AdminOffNote() {
  return (
    <div className="feedoff">
      <b>The activity feed is turned off by the Admin.</b>
      <div className="ghost">Someone with Admin access can turn it back on in Admin &gt; Settings &gt; Feature flags. Nothing is fetched or kept while it is off.</div>
    </div>
  );
}

/** Time since the loop started, `mm:ss` (or `h:mm:ss`), as the feed's left column shows it. */
export function feedTime(at: number, startedAt: number): string {
  const s = Math.max(0, Math.floor((at - startedAt) / 1000));
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h ? `${h}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

export { Redacted };

/** Who sent an answer or message from Podium, as the feed names them: "You" for the signed-in person (#206). */
function senderOf(by: string | undefined, me: string | null): string {
  if (!by) return "Someone";
  return me && nameKey(by) === nameKey(me) ? "You" : by;
}

function Entry(props: { e: FeedEntry; startedAt: number; fresh: boolean; running: boolean; machineOutput: boolean | null | undefined; anchor: RowAnchor }) {
  const { e } = props;
  const adminOutput = useContext(ActivityOutputFlag);
  const k = KIND[e.kind];
  const respond = useRespond();
  const harness = useHarness();
  const me = respond?.me?.signedIn ? respond.me.name : null;
  const space = e.text.indexOf(" ");
  const name = e.kind === "tool" ? (space < 0 ? e.text : e.text.slice(0, space)) : "";
  const arg = e.kind === "tool" && space >= 0 ? e.text.slice(space + 1) : "";
  // Only a Bash row opens: the mod sends a whole command and output for no other tool (#431).
  if (e.kind === "tool" && isShellTool(harness.id, name)) {
    const stored = e.key !== undefined && e.key.startsWith("h") && e.live !== true;
    const running = props.running && !stored && e.output === undefined && !e.done;
    return (
      <BashRow
        className={`${k.cls}${props.fresh ? " new" : ""}`}
        time={feedTime(e.at, props.startedAt)}
        timeTitle={new Date(e.at).toLocaleTimeString()}
        kindLabel={k.label}
        icon={k.icon}
        line={arg}
        cut={e.text.length >= LINE_CUT}
        anchor={props.anchor}
        d={{ command: e.command, output: e.output, done: e.done, failed: e.failed, exitCode: e.exitCode, running, missing: missingOutput({ stored, adminOn: adminOutput, machineOn: props.machineOutput, running }) }}
      />
    );
  }
  return (
    <li className={`${k.cls}${props.fresh ? " new" : ""}`}>
      <span className="at" title={new Date(e.at).toLocaleTimeString()}>
        {feedTime(e.at, props.startedAt)}
      </span>
      <span className="k" role="img" aria-label={k.label} title={k.label}>
        {k.icon}
      </span>
      <span className="body">
        {e.kind === "tool" ? (
          <>
            <span className="name">{name}</span> <span className="arg"><Redacted text={arg} /></span>
          </>
        ) : e.kind === "podium" ? (
          <>
            <span className="who">{senderOf(e.by, me)}, from Podium:</span> {e.text}
            {e.note && <span className="q"> {e.note}</span>}
          </>
        ) : (
          <Redacted text={e.text} />
        )}
      </span>
    </li>
  );
}

/**
 * The list with its follow-the-latest behaviour: it stays at the bottom until the viewer scrolls up, and a pill brings it back.
 * `active` is whether the loop is still working (#598). Only the newest entry can read as running: a Bash call with no `done` and
 * no output, last in the list, in a loop that is working. An older reporter sends no `done` without output, so any earlier call
 * with none could have finished long ago; a later entry, text included, means the call returned. A call running beside another
 * one reads as not collected until it reports, which claims nothing false.
 */
export function FeedList(props: { feed: FeedState; startedAt: number; empty: string; machineOutput?: boolean | null; active?: boolean }) {
  const list = useRef<HTMLOListElement>(null);
  const [following, setFollowing] = useState(true);
  const lastSeq = useRef(0);
  const entries = props.feed.entries;
  // Any entry an hour or more into the loop shows h:mm:ss, which needs a wider time column for every row.
  const needsHours = entries.some((e) => e.at - props.startedAt >= 3_600_000);
  const newest = entries.length ? entries[entries.length - 1]! : null;
  // Stored entries count apart from the live ones (#432), so the newest is told by its key, not its seq alone.
  const newestKey = newest ? (newest.key ?? String(newest.seq)) : "";
  const newestSeq = newest && !newest.key ? newest.seq : 0;

  // The newest row can grow after it arrived (the output of a call that finished): a list that follows keeps its end in view.
  const newestGrowth = newest ? `${newest.output?.length ?? -1}|${newest.done === true}` : "";
  useLayoutEffect(() => {
    const el = list.current;
    if (el && following) el.scrollTop = el.scrollHeight;
  }, [newestKey, following, newestGrowth]);
  useEffect(() => {
    lastSeq.current = newestSeq;
  }, [newestSeq]);
  // Older entries prepended by Show older (#432) push the viewer's place down: add the growth back to scrollTop.
  const firstKey = entries.length ? (entries[0]!.key ?? String(entries[0]!.seq)) : "";
  const prev = useRef<{ first: string | null; newest: string; height: number }>({ first: null, newest: "", height: 0 });
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const p = prev.current;
    if (p.first !== null && firstKey !== p.first && newestKey === p.newest) el.scrollTop += el.scrollHeight - p.height;
    prev.current = { first: firstKey, newest: newestKey, height: el.scrollHeight };
  });

  const anchor = useRowAnchor(list, following);

  const onScroll = () => {
    const el = list.current;
    if (el) setFollowing(el.scrollTop + el.clientHeight >= el.scrollHeight - 6);
  };
  const jump = () => {
    setFollowing(true);
    list.current?.focus();
  };

  return (
    <div className="feedwrap">
      <ol className={needsHours ? "feed hours" : "feed"} ref={list} aria-label="Recent activity, newest last" tabIndex={0} onScroll={onScroll} /* NOSONAR S6845: a focusable scroll region, by design */>
        {entries.length ? entries.map((e) => <Entry key={e.key ?? e.seq} running={props.active === true && e === newest} e={e} startedAt={props.startedAt} fresh={!e.key && e.seq > lastSeq.current && lastSeq.current > 0} machineOutput={props.machineOutput} anchor={anchor} />) : <li className="empty">{props.empty}</li>}
      </ol>
      {!following && (
        <button type="button" className="jump" onClick={jump}>
          Jump to latest
        </button>
      )}
    </div>
  );
}

export function EverySelect(props: { id: string; every: number; onChange: (n: number) => void }) {
  return (
    <span className="live">
      <label htmlFor={props.id} className="sub">
        Refresh every
      </label>
      <select id={props.id} aria-label="Refresh interval" value={props.every} onChange={(e) => props.onChange(Number(e.target.value))}>
        {EVERY_CHOICES.map((n) => (
          <option key={n} value={n}>
            {n}s
          </option>
        ))}
      </select>
    </span>
  );
}

/** The status row under the feed: each text on one line, the count cut with an ellipsis (its full text is the tooltip). */
export function FeedStatus(props: { count: string; when: string }) {
  return (
    <div className="feedfoot stat">
      <span className="count" title={props.count}>{props.count}</span>
      <span className="when">{props.when}</span>
    </div>
  );
}

/** "Show older" under the feed, while more stored entries wait (#432). Renders nothing without them. */
export function OlderRow(props: { feed: FeedState }) {
  const { feed } = props;
  if (!feed.stored?.hasOlder) return null;
  return (
    <div className="feedfoot stat older">
      <span className="count">Showing the newest {feed.entries.length}</span>
      <button type="button" className="btn sm" onClick={() => void feed.loadOlder()}>
        Show older
      </button>
    </div>
  );
}

const WHO_CAN = "Only the owner and the Admin can open it. Recognized secrets are removed before anything is shown or kept.";

/** The fixed line under the footer. With stored history it says how long the entries stay and who can read them. */
export function feedNote(feed: FeedState): string {
  const st = feed.stored;
  if (!st) return "Kept only while someone is watching. Closing this clears it. Recognized secrets are removed before anything is shown or kept.";
  if (!st.canRead) return "Stored activity can hold anything an agent read or ran, so it is not shown to other viewers.";
  if (st.keptUntil !== null) return `Kept until ${fmtDay(st.keptUntil)}, then purged. ${WHO_CAN}`;
  if (st.policy === "end") return `Kept until the session ends, then removed. ${WHO_CAN}`;
  return `Kept until the session is removed from Podium. ${WHO_CAN}`;
}

/**
 * The feed's empty text. Only when history is kept does it change: another viewer is told who can open it, and a viewer
 * who is not signed in is told to sign in.
 */
export function feedEmpty(feed: FeedState, signedIn: boolean | null, fallback: string): string {
  const st = feed.stored;
  if (!st || st.canRead) return fallback;
  // A session reported with the admin secret is owned by "Admin": naming it twice reads wrongly.
  const adminOwned = st.owner === "Admin";
  const owner = st.owner ?? "its owner";
  if (signedIn === false) return adminOwned ? "History is kept for this session. Sign in as an Admin to open it." : `History is kept for this session. Sign in as ${owner} or an Admin to open it.`;
  const plain = adminOwned ? "History is kept for this session. Only an Admin can open it." : `History is kept for this session. Only ${owner} and the Admin can open it.`;
  // Where the page does not know whether the viewer is signed in (the History page has no sign-in state), the line offers the sign-in too.
  if (signedIn === null) return `${plain} ${adminOwned ? "Sign in if you are one." : "Sign in if that is you."}`;
  return plain;
}

/** What the feed says in place of its entries when the server refused it (#1082): nobody signed in (401), or a person who is neither the owner nor an Admin (403). */
export function refusedEmpty(refused: 401 | 403, owner: string | null): string {
  const adminOwned = owner === null || owner === "Admin";
  if (refused === 401) return adminOwned ? "The live activity is open to the session's Admin. Sign in as an Admin to see it." : `The live activity is open to ${owner} and the Admin. Sign in as ${owner} or an Admin to see it.`;
  return adminOwned ? "The live activity is open to an Admin only." : `The live activity is open to ${owner} and the Admin only.`;
}

export function footer(feed: FeedState, active: boolean, isMain: boolean, now: number): [string, string] {
  const st = feed.stored;
  let count: string;
  if (feed.refused) count = "Nothing to show";
  else if (st) count = !st.canRead ? "Nothing to show" : `${fmtCount(st.total)} stored ${st.total === 1 ? "entry" : "entries"}${st.since === null ? "" : ` since ${fmtDay(st.since)}`}`;
  else count = feed.seen === 0 ? "Nothing yet" : `Last ${feed.entries.length} of ${feed.seen} since you started watching`;
  let when: string;
  if (feed.refused) when = "Not shown";
  else if (!feed.live) when = "No more updates";
  else if (!active) when = isMain ? "Session ended, no more updates" : "Agent finished, no more updates";
  else if (feed.failed) when = "Could not reach the server, retrying";
  else if (feed.fetchedAt === null) when = "Starting";
  else {
    const ago = Math.max(0, Math.round((now - feed.fetchedAt) / 1000));
    // The same wording from the first second: "just now" is wider than "3s ago" and made the footer reflow every tick.
    when = `Updated ${ago}s ago`;
  }
  return [count, when];
}

/**
 * The Activity section for one loop: an agent's id, or MAIN_LOOP for the orchestrator. `active` is whether the loop
 * is still working; `now` ticks once a second for the "Updated" line. `adminOn` is the Admin's `activity-feed` flag from
 * the console's state (left out where the state is not at hand, as in History: the route's reply says it then).
 */
export function ActivityFeed(props: { s: SessionView; loop: string; title: string; startedAt: number; active: boolean; now: number; isMain?: boolean; adminOn?: boolean; fetchActivity?: FetchActivity; fetchHistory?: FetchHistory }) {
  const { s, active } = props;
  const old = s.reporter === "mod" && reporterBelow(s, ACTIVITY_REPORTER_MINOR);
  const enabled = s.reporter === "mod" && !old && s.activityFeed !== false;
  const [every, setEvery] = useState(readEvery);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ActivityTab>("output");
  const opener = useRef<HTMLButtonElement>(null);
  // A shell or monitor can outlive the agent that started it (#1242): while this loop's own list holds a running item it is still being asked.
  const feed = useActivityFeed({ sessionId: s.id, loop: props.loop, enabled, active, every, adminOn: props.adminOn, fetchActivity: props.fetchActivity, fetchHistory: props.fetchHistory });
  // Asked still: the loop works, or its own list holds a running item. The footer and the interval picker follow that, not the agent's status alone.
  const polling = active || feed.background.some((i) => i.state === "running");
  const respond = useRespond();
  // An Admin whose stored view of another person's Activity stays open keeps that person's notice alive (#1074); the read itself was recorded by the route.
  const me = respond?.me;
  const readingOthers = !!me?.signedIn && me.admin === true && !!feed.stored?.canRead && !!s.owner && s.owner !== "Admin" && !ownsSession(s, me);
  useReadingPing("activity", s.id, props.loop, readingOthers);
  // The same for the live feed (#1082): each poll is itself a read the server recorded; the ping keeps the notice alive between slow polls.
  const watchingOthers = !!me?.signedIn && me.admin === true && feed.fetchedAt !== null && !feed.refused && !!s.owner && s.owner !== "Admin" && !ownsSession(s, me);
  useReadingPing("live", s.id, props.loop, watchingOthers);

  const pick = useCallback((n: number) => {
    setEvery(n);
    writeEvery(n);
  }, []);
  const close = useCallback(() => {
    setOpen(false);
    opener.current?.focus();
  }, []);

  if (s.reporter !== "mod") return null;
  // The Admin's switch wins over the reporter's option: with it off, nothing would show even with the option on.
  const adminOff = props.adminOn === false || feed.adminOff;
  const who = props.isMain ? "the orchestrator works" : "the agent works";
  if (!adminOff && (old || s.activityFeed === false)) {
    return (
      <>
        <span className="lab">Activity</span>
        <div className="feedoff">
          <b>Recent tool calls and text appear here while {who}.</b>
          <div className="ghost">
            {old ? (
              `The activity feed needs podium-reporter 0.13.0 or later. This session reports ${reporterVersionLabel(s)}. ${UPDATE}`
            ) : (
              <>
                Turn on the <code>activityFeed</code> option (Send an agent’s recent activity) of podium-reporter to see them:{" "}
                {s.harness === "opencode" ? (
                  <>
                    add <code>{optionVariable("activityFeed")}=true</code> to <code>{OPENCODE_SETTINGS_FILE}</code>, then run <code>{OPENCODE_RESTART}</code>.
                  </>
                ) : (
                  <>
                    in Claude Code, run <code>{OPTION_CMD}</code>, or in the Claude desktop app, open {DESKTOP_OPTIONS}.
                  </>
                )}{" "}
                Each entry is redacted and cut to 300 characters before it is sent.
              </>
            )}
          </div>
        </div>
      </>
    );
  }

  const emptyBase = !feed.live
    ? "This session is no longer live. Activity is kept only while someone watches a running session."
    : active
      ? "Watching from now. Earlier activity is not kept, and nothing is kept after you close this."
      : `${props.isMain ? "The session has ended" : "This agent has finished"}. Activity is kept only while someone watches it run.`;
  const empty = feed.refused ? refusedEmpty(feed.refused, s.owner) : feedEmpty(feed, respond?.me ? respond.me.signedIn : null, emptyBase);
  // Date.now() rather than `now` for "Updated": fetchedAt is this browser's time. `now` ticking re-renders it.
  const [count, when] = footer(feed, polling, !!props.isMain, Date.now());

  // The modal stays in one place in the tree, so one that is open when the flag flips keeps its focus and only swaps
  // its content for the note.
  return (
    <>
      {adminOff ? (
        <>
          <span className="lab">Activity</span>
          <AdminOffNote />
        </>
      ) : (
        <>
          <div className="lab feedlab">
            <span className="tools">
              <span>Activity</span>
              <button
                type="button"
                className="expand"
                ref={opener}
                aria-haspopup="dialog"
                // The orchestrator's Expand opens the Respond modal (#206): the same feed, with the answer panel and the message box.
                onClick={() => (props.isMain && respond ? respond.open(s.id, opener.current) : setOpen(true))}
              >
                {ICON_EXPAND}
                Expand
              </button>
            </span>
            {polling && <EverySelect id={`every-${props.loop}`} every={every} onChange={pick} />}
          </div>
          <FeedList feed={feed} startedAt={props.startedAt} empty={empty} machineOutput={s.activityOutput} active={active} />
          <OlderRow feed={feed} />
          <FeedStatus count={count} when={when} />
          <div className="feedfoot">
            <span>{feedNote(feed)}</span>
          </div>
        </>
      )}
      {open && (
        <Modal titleId="activityTitle" title="Activity" sub={props.title} onClose={close} className="modal-feed" actions={polling && !adminOff ? <EverySelect id={`every-m-${props.loop}`} every={every} onChange={pick} /> : undefined}>
          <ActivityTabs tab={tab} onTab={setTab} count={s.backgroundOutput == null ? null : feed.background.length} idPrefix={`act-${props.loop}`} />
          <div className="mb feedmb" role="tabpanel" id={`act-${props.loop}-panel`} aria-labelledby={`act-${props.loop}-tab-${tab}`}>
            {tab === "background" ? (
              <BackgroundPane s={s} items={feed.background} now={Date.now()} when={when} adminOff={adminOff} refused={feed.refused ? refusedEmpty(feed.refused, s.owner) : null} />
            ) : adminOff ? (
              <AdminOffNote />
            ) : (
              <>
                <FeedList feed={feed} startedAt={props.startedAt} empty={empty} machineOutput={s.activityOutput} active={active} />
                <OlderRow feed={feed} />
                <FeedStatus count={count} when={when} />
                {feed.stored && (
                  <div className="feedfoot">
                    <span>{feedNote(feed)}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
