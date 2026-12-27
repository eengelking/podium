// The reviewer a project member runs by hand, in My memories (#1407, SPEC 13.6 and 13.8, mockup/podium-my-memories.html "Review" and "Settings > Reviewer"): the person's Reviewer switch, starting a run on one of their live
// sessions, and the proposals the run makes, which change nothing until the person approves them. An out-of-date one is dismissed or asked again (#1727). A proposal's words and the text it proposes are written by an agent: every one is drawn as a text node and never as markup,
// and nothing here follows them. There is no Admin read: the routes refuse the admin secret and answer another person's proposal as not found, so there is nothing here to tell anyone about.
// Every list reads again when the stream's content-free `brain` counter moves (at most once a second), like the rest of the page.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel, Section } from "./admin/Page";
import { Blank } from "./components/Blank";
import { Tip } from "./components/Tip";
import { untilWord } from "./MemoryListDialogs";
import { IconCheck, IconClock, IconInfo, IconOff, IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { hashOf, plural, raiseRestored, raiseSaid, refusalOf, useLive } from "./memoriesView";
import { fmtCount } from "./format";
import { whenOf } from "./recordLines";
import { diffOf, TextDiff } from "./requestParts";
import { Md, targetsOf } from "./MemoryText";
import { memoriesApi, type ReviewApi, type ReviewChange, type ReviewPreview, type ReviewProposal, type ReviewProposalDetail, type ReviewProposalList, type ReviewRun, type ReviewState } from "./respondApi";

/** The names the server sent for a text's links, as `Md` reads them. */
const linksOf = (names: Record<string, string> = {}) => targetsOf(Object.entries(names).map(([id, name]) => ({ id, name })));
/** The most characters of a rejection's reason the server takes. */
const REASON_MAX = 200;
const SETTINGS_HASH = hashOf({ view: "reviewer" });

const KIND: Record<ReviewChange, { label: string; tone: string; icon: ReactNode }> = {
  edit: { label: "Edit", tone: "soon", icon: <IconInfo /> },
  flag: { label: "Flag", tone: "serious", icon: <IconWarn /> },
  merge: { label: "Merge", tone: "soon", icon: <IconInfo /> },
  delete: { label: "Delete", tone: "bad", icon: <IconX /> },
};

const STATE: Record<ReviewState, { label: string; tone: string; icon: ReactNode }> = {
  open: { label: "Waiting for you", tone: "soon", icon: <IconClock /> },
  approved: { label: "Approved", tone: "ok", icon: <IconCheck /> },
  requested: { label: "Sent as a request", tone: "soon", icon: <IconClock /> },
  rejected: { label: "Rejected", tone: "bad", icon: <IconX /> },
  stale: { label: "Out of date", tone: "serious", icon: <IconWarn /> },
  expired: { label: "Expired", tone: "off", icon: <IconOff /> },
  // Neither tab lists these two (#1727): a dismissed or asked-again proposal is gone from the page.
  dismissed: { label: "Dismissed", tone: "off", icon: <IconOff /> },
  again: { label: "Asked again", tone: "off", icon: <IconOff /> },
};

/** Where focus goes when a proposal leaves the Review page, and a project's page: the first of these that is there. */
const REVIEW_FOCUS = ['[data-testid="review-row"][aria-current="true"]', '[data-testid="review-tab-open"]'];
const MAINTAIN_FOCUS = ['[data-testid="maintainer-proposals"] .mm-decide button', "h1"];

/**
 * After a proposal's buttons went with it (#1727): focus goes to the first of `selectors` that is there, unless the person has put it elsewhere since. The function returned is told which proposal was cleared.
 * It happens when React has drawn the list without that proposal, never after a frame: on a busy machine the frame came first, the old button still had focus, and focus was then lost with it (#1780).
 */
function useFocusWhenGone(rows: ReviewProposal[] | null, selectors: string[]): (id: string) => void {
  const [gone, setGone] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (gone === null || !rows || rows.some((p) => p.id === gone)) return;
    setGone(null);
    if (document.activeElement && document.activeElement !== document.body) return;
    for (const s of selectors) {
      const el = document.querySelector<HTMLElement>(s);
      if (!el) continue;
      // A heading takes focus only with a tab index.
      if (el.tagName === "H1") el.tabIndex = -1;
      el.focus();
      return;
    }
  }, [gone, rows, selectors]);
  return setGone;
}

/** The count the menu shows beside Review: what waits on the person (open and out of date). Not shown as zero while it cannot be read. */
export function useReviewCount(api: ReviewApi, rev: number, on: boolean): number {
  const [n, setN] = useState(0);
  const load = useCallback(async () => {
    if (!on) return;
    try {
      setN((await api.proposals("open", 1, 25)).counts.open);
    } catch {
      // The page says why when it is opened.
    }
  }, [api, on]);
  useLive(rev, load, String(on));
  return n;
}

/** Settings > Reviewer: the person's switch. Off by default. Turning it off ends their open runs at once. */
export function ReviewerSettingsPage({ api, rev }: { api: ReviewApi; rev: number }) {
  const [state, setState] = useState<{ reviewer: boolean; brainOn: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const s = await api.settings();
      setState({ reviewer: s.reviewer, brainOn: s.brainOn });
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api]);
  useLive(rev, load, "reviewer");
  const toggle = async () => {
    if (!state || busy) return;
    setBusy(true);
    try {
      const r = await api.setReviewer(!state.reviewer);
      setState({ reviewer: r.reviewer, brainOn: r.brainOn });
      setErr("");
      if (!r.reviewer && r.ended > 0) raiseSaid({ id: "reviewer-runs", title: `${plural(r.ended, "open run", "open runs")} ended`, text: "" });
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader title="Reviewer" lead="Settings for the review in Upkeep > Review." />
      {err && !state ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !state ? (
        <p className="hint">Loading…</p>
      ) : (
        <Panel>
          <div className="srow">
            <div className="setname">
              <b id="rv-n">Reviewer</b>
              <p className="hint ink2" id="rv-d">
                Lets you start a review. It runs in your own session, on your model and tokens. Off by default. It needs the brain on, and the session's reporter set to Read and write in My reporters. Turning it off ends any run that is open.
              </p>
            </div>
            <div className="sw">
              <button type="button" role="switch" aria-checked={state.reviewer} aria-labelledby="rv-n rv-s" aria-describedby="rv-d" data-testid="reviewer-switch" disabled={busy} onClick={() => void toggle()} />
              <span id="rv-s">{state.reviewer ? "On" : "Off"}</span>
            </div>
          </div>
          {!state.brainOn && (
            <p className="hint mm-pad" data-testid="reviewer-brain-off">
              An Admin has turned the brain off for this server, so a review cannot start until it is on.
            </p>
          )}
          {err && (
            <div className="errbox mm-pad" role="alert">
              {err}
            </div>
          )}
        </Panel>
      )}
    </>
  );
}

const minutesLeft = (run: ReviewRun, now: number): string => {
  const m = Math.max(0, Math.ceil((run.expiresAt - now) / 60_000));
  return m >= 90 ? `${Math.round(m / 60)} hours` : plural(m, "minute", "minutes");
};

/** One open run: where it runs, how much it has read and proposed, when it ends, and End run. */
function RunLine({ run, now, onEnd, busy }: { run: ReviewRun; now: number; onEnd: () => void; busy: boolean }) {
  return (
    <li className="mm-runline" data-testid="review-run">
      <div>
        <span className="badge soon">
          <IconClock />
          Running{run.session ? ` on ${run.session}` : ""}
        </span>{" "}
        <b>{run.project}</b>
        <span className="sub hint">
          {run.live ? "" : "The session is not live. "}Read {plural(run.reads, "memory", "memories")}, made {plural(run.proposals, "proposal", "proposals")} of at most {run.limits.proposals}. Ends in about {minutesLeft(run, now)}.
        </span>
      </div>
      <button type="button" className="btn sm" disabled={busy} data-testid="review-end-run" onClick={onEnd} aria-label={`End run in ${run.project}`}>
        End run
      </button>
    </li>
  );
}

/** Start a review: the project, the session that runs it, what it may read and how much there is, then the person's confirmation. The server decides which sessions can do it, and says why one cannot. */
function StartReview({ api, projects, rev, onStarted }: { api: ReviewApi; projects: { id: number; name: string }[]; rev: number; onStarted: () => void }) {
  const [pid, setPid] = useState<number | null>(projects[0]?.id ?? null);
  const [pre, setPre] = useState<ReviewPreview | null>(null);
  const [session, setSession] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    if (pid === null) return;
    try {
      const p = await api.preview(pid);
      setPre(p);
      setErr("");
      // A choice that is no longer one of the sessions that can run it is dropped, and the first that can is picked.
      setSession((cur) => (p.sessions.some((s) => s.id === cur && s.eligible) ? cur : (p.sessions.find((s) => s.eligible)?.id ?? "")));
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, pid]);
  useLive(rev, load, String(pid));
  if (projects.length === 0) return <Blank title="No project to review">A review reads one project's memories. You are not a member of a project yet.</Blank>;
  const start = async () => {
    if (pid === null || session === "" || busy) return;
    setBusy(true);
    try {
      await api.start(pid, session);
      setErr("");
      onStarted();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const can = pre !== null && pre.run === null && session !== "";
  return (
    <Section id="rv-start" title="Start a review" help="One run at a time in a project, on one of your live sessions.">
      <Panel>
        <div className="tool alone">
          <div className="f">
            <label htmlFor="rv-project">Project</label>
            <select
              id="rv-project"
              className="field"
              data-testid="review-project"
              value={pid ?? ""}
              onChange={(e) => {
                setPre(null);
                setPid(Number(e.target.value));
              }}
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="f grow">
            <label htmlFor="rv-session">Session that runs it</label>
            <select id="rv-session" className="field" data-testid="review-session" value={session} disabled={!pre || pre.sessions.length === 0} onChange={(e) => setSession(e.target.value)}>
              {!pre || pre.sessions.length === 0 ? <option value="">No live session in this project</option> : null}
              {pre?.sessions.map((s) => (
                <option key={s.id} value={s.id} disabled={!s.eligible}>
                  {s.name}
                  {s.eligible ? "" : " (cannot run it)"}
                </option>
              ))}
            </select>
          </div>
        </div>
        {pre && pre.sessions.some((s) => !s.eligible) && (
          <ul className="mm-pad mm-whys" data-testid="review-why">
            {pre.sessions
              .filter((s) => !s.eligible)
              .map((s) => (
                <li key={s.id} className="hint">
                  <b>{s.name}:</b> {s.why}
                </li>
              ))}
          </ul>
        )}
        {pre && pre.sessions.length === 0 && (
          <p className="hint mm-pad" data-testid="review-no-session">
            None of your live sessions started in {pre.project.name}. Start a session there, with its reporter set to Read and write, and it appears here.
          </p>
        )}
        {pre && (
          <div className="mm-pad">
            <dl className="kv" data-testid="review-estimate">
              <div className="kvrow">
                <dt>May read</dt>
                <dd>The project memories of {pre.project.name} and your own memories there. Never another person&apos;s personal ones.</dd>
              </div>
              <div className="kvrow">
                <dt>Estimate</dt>
                <dd>
                  {plural(pre.estimate.reads, "memory", "memories")}, about {fmtCount(pre.estimate.tokens)} input tokens
                </dd>
              </div>
              <div className="kvrow">
                <dt>Runs on</dt>
                <dd>Your session, your model, your tokens. What it reads stays in that transcript.</dd>
              </div>
              <div className="kvrow">
                <dt>Ends</dt>
                <dd>
                  After {pre.limits.proposals} proposals or {pre.limits.minutes / 60} hours, or when you end it, or when the session ends.
                </dd>
              </div>
            </dl>
          </div>
        )}
        {pre?.run && (
          <p className="hint mm-pad" data-testid="review-already">
            A run is already open in this project, on {pre.run.session ?? "a session that is gone"}. End it to start another.
          </p>
        )}
        {!pre?.reviewer && pre && (
          <p className="hint mm-pad">
            Your Reviewer switch is off. <a href={SETTINGS_HASH}>Open Settings &gt; Reviewer</a>.
          </p>
        )}
        {err && (
          <div className="errbox mm-pad" role="alert" data-testid="review-start-err">
            {err}
          </div>
        )}
        <div className="mm-acts">
          <button type="button" className="btn pri" data-testid="review-start" aria-disabled={can && !busy ? undefined : "true"} onClick={() => can && void start()}>
            Start review
          </button>
          <span className="hint">The session you pick does the work and proposes changes. Nothing changes until you approve a proposal.</span>
        </div>
      </Panel>
    </Section>
  );
}

/** The Review page: the open runs, the start of a run, and the proposals as a list and the one picked, like the Inbox. */
export function ReviewPage({ api, rev, now, projects, selected }: { api: ReviewApi; rev: number; now: number; projects: { id: number; name: string; maintainer: boolean }[]; selected: string | null }) {
  const [reviewer, setReviewer] = useState<boolean | null>(null);
  const [runs, setRuns] = useState<ReviewRun[]>([]);
  const [tab, setTab] = useState<"open" | "decided">("open");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [list, setList] = useState<ReviewProposalList | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const [s, r, l] = await Promise.all([api.settings(), api.runs(), api.proposals(tab, page, pageSize)]);
      setReviewer(s.reviewer);
      setRuns(r.runs.filter((x) => x.open));
      setList(l);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, tab, page, pageSize]);
  const reload = useLive(rev, load, `${tab}|${page}|${pageSize}`);
  const cleared = useFocusWhenGone(list?.rows ?? null, REVIEW_FOCUS);
  useEffect(() => {
    // A page that was the last and has emptied (a decision) shows the one before it.
    if (list && list.rows.length === 0 && list.total > 0 && page > 1) setPage(page - 1);
  }, [list, page]);
  const end = async (id: string) => {
    setBusy(true);
    try {
      await api.end(id);
      raiseSaid({ id: "review-run", title: "The run ended", text: "Its proposals stay here." });
      await reload();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const pick = list ? (list.rows.find((p) => p.id === selected) ?? list.rows[0] ?? null) : null;
  let body: ReactNode;
  if (err && !list) {
    body = (
      <div className="errbox" role="alert">
        {err}
      </div>
    );
  } else if (reviewer === null || !list) body = <p className="hint">Loading…</p>;
  else if (!reviewer && runs.length === 0 && list.counts.open + list.counts.decided === 0) {
    body = (
      <Blank title="Reviewer is off">
        Turn it on in Settings &gt; Reviewer to start a review.{" "}
        <a className="btn sm" href={SETTINGS_HASH} data-testid="review-open-settings">
          Open Settings &gt; Reviewer
        </a>
      </Blank>
    );
  } else {
    body = (
      <>
        {runs.length > 0 && (
          <Panel>
            <ul className="mm-rows" aria-label="Open runs">
              {runs.map((r) => (
                <RunLine key={r.id} run={r} now={now} busy={busy} onEnd={() => void end(r.id)} />
              ))}
            </ul>
          </Panel>
        )}
        {reviewer ? (
          <StartReview api={api} projects={projects} rev={rev} onStarted={() => (raiseSaid({ id: "review-run", title: "The review started", text: "" }), void reload())} />
        ) : (
          <p className="hint">
            Your Reviewer switch is off, so no new run can start. <a href={SETTINGS_HASH}>Open Settings &gt; Reviewer</a>.
          </p>
        )}
        {err && (
          <div className="errbox" role="alert">
            {err}
          </div>
        )}
        <Section id="rv-props" title="Proposals" help="What your review agent suggests. Nothing changes until you approve it.">
          <span className="seg" role="group" aria-label="Proposals to show">
            <button type="button" aria-pressed={tab === "open"} data-testid="review-tab-open" onClick={() => (setTab("open"), setPage(1))}>
              Waiting {list.counts.open}
            </button>
            <button type="button" aria-pressed={tab === "decided"} data-testid="review-tab-decided" onClick={() => (setTab("decided"), setPage(1))}>
              Decided {list.counts.decided}
            </button>
          </span>
          {list.rows.length === 0 || !pick ? (
            <Blank title={tab === "open" ? "No proposals waiting" : "Nothing decided yet"}>
              {tab === "open" ? (runs.length > 0 ? "The run is still going. New proposals show here." : "Start a review and its proposals show here.") : "A proposal you approve or reject, and one that became a request, is kept here for 90 days."}
            </Blank>
          ) : (
            <div className="panel mm-inbox">
              <nav className="mm-ilist" aria-label="Proposals">
                <p className="mm-ilh" data-testid="review-count">
                  {plural(list.total, "proposal", "proposals")}
                </p>
                <ul>
                  {list.rows.map((p) => (
                    <li key={p.id}>
                      <a className="mm-irow" href={hashOf({ view: "review", id: p.id })} aria-current={p.id === pick.id ? "true" : undefined} data-testid="review-row">
                        <span className="mm-iname">{p.name ?? "A memory that is gone"}</span>
                        <span className="mm-imeta">
                          {p.stale || p.state === "stale" ? "Out of date. " : ""}
                          {KIND[p.change].label}, {whenOf(p.createdAt)}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
                <Pager id="rv-pager" page={list.page} pageSize={list.pageSize} total={list.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
              </nav>
              <ProposalDetail
                key={pick.id}
                api={api}
                row={pick}
                maintainer={projects.find((p) => p.id === pick.projectId)?.maintainer === true}
                projectName={projects.find((p) => p.id === pick.projectId)?.name ?? "the project"}
                onDecided={() => void reload()}
                onGone={() => (cleared(pick.id), void reload())}
              />
            </div>
          )}
        </Section>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Review" lead="An agent of yours reads your memories and proposes fixes for ones that look wrong, stale, duplicated or unsafe. Nothing changes until you approve a proposal." />
      {body}
    </>
  );
}

/** What the person reads next to the proposal: who made it and the warning that its words are an agent's. */
function Who({ row }: { row: ReviewProposal }) {
  return (
    <p className="hint">
      Proposed by {row.agent?.name ?? "the review agent"} for {row.starter.name}&apos;s run, {whenOf(row.createdAt)}.
    </p>
  );
}

/** The lower-right card of an approved proposal (#1683, the board's section 32). A delete can be undone from it. */
function sayApproved(row: ReviewProposal, projectName: string): void {
  const name = row.name ?? "The memory";
  const text = { edit: "has a new version.", flag: "is flagged.", merge: "is replaced by the other memory.", delete: "is in Recently deleted." }[row.change];
  const undo = () =>
    void memoriesApi.restore(row.memoryId).then(
      () => raiseRestored({ id: row.memoryId, name }, projectName),
      (e: unknown) => raiseSaid({ id: "review-decided", title: "Not restored", text: refusalOf(e) }),
    );
  raiseSaid({ id: "review-decided", title: "Done", text: `${name} ${text}`, ...(row.change === "delete" ? { act: { label: "Undo: restore it", run: undo } } : {}) });
}

function ProposalDetail({ api, row, maintainer, projectName, onDecided, onGone }: { api: ReviewApi; row: ReviewProposal; maintainer: boolean; projectName: string; onDecided: () => void; onGone: () => void }) {
  const [d, setD] = useState<ReviewProposalDetail | null>(null);
  const [err, setErr] = useState("");
  const [asking, setAsking] = useState<null | "approve" | "reject">(null);
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    let live = true;
    setD(null);
    api
      .proposal(row.id)
      .then((r) => live && (setD(r), setErr("")))
      .catch((e) => live && setErr(refusalOf(e)));
    return () => {
      live = false;
    };
    // The detail is read again when the row changes under it: it went out of date, or it was decided.
  }, [api, row.id, row.state, row.stale]);
  const kind = KIND[row.change];
  const stale = row.state === "stale" || (row.state === "open" && row.stale);
  const state = STATE[row.state];
  // A project memory's proposal is the maintainers' to decide, and only the flag among them is decided here (the others became requests when they were made).
  const mayApprove = row.state === "open" && !row.stale && (row.kind === "personal" || (maintainer && row.change === "flag"));
  // Reject, or for an out-of-date proposal Dismiss and Ask again.
  const mayDecide = (row.state === "open" || row.state === "stale") && (row.kind === "personal" || maintainer);
  const memory = row.name ?? "A memory that is gone";
  const open = (which: "approve" | "reject", el: HTMLButtonElement) => {
    opener.current = el;
    setAsking(which);
  };
  // No reason and no question before either (#1727, the board's out-of-date state).
  const clear = async (how: "dismiss" | "again") => {
    if (busy) return;
    setBusy(true);
    try {
      await api[how](row.id);
      raiseSaid(
        how === "dismiss"
          ? { id: "review-decided", title: "Dismissed", text: "The memory stays as it is." }
          : { id: "review-decided", title: "Asked again", text: "The review looks at the current version and may propose again." },
      );
      onGone();
    } catch (e) {
      setErr(refusalOf(e));
      setBusy(false);
    }
  };
  const diff = d && row.change === "edit" && d.proposed ? diffOf({ action: "update" }, d.proposed, d.current ? { ...d.current.content, resources: [] } : null, null) : null;
  return (
    <section className="mm-idet" aria-labelledby="rv-det-h" data-testid="review-detail">
      <div className="dhead">
        <div>
          <h2 id="rv-det-h">
            <span className={`badge ${kind.tone}`}>
              {kind.icon}
              {kind.label}
            </span>{" "}
            {row.state === "approved" || d?.current ? (
              <a className="mm-open mono" href={hashOf({ view: "memory", id: row.memoryId })}>
                {memory}
              </a>
            ) : (
              <span className="mono">{memory}</span>
            )}
            {/* A proposal that waits says so by being under Waiting, out of date too: the board's head has no badge for it. */}
            {row.state !== "open" && !stale && (
              <>
                {" "}
                <span className={`badge ${state.tone}`} data-testid="review-state">
                  {state.icon}
                  {state.label}
                </span>
              </>
            )}
          </h2>
          <Who row={row} />
        </div>
      </div>
      <p className="hint mm-pad0 mm-padx" data-testid="review-warning">
        The words below were written by an agent. They are shown as plain text, and nothing in them is run or followed.
      </p>
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {stale ? (
        <p className="mm-what mm-pad" data-testid="review-stale">
          <b>Out of date.</b> The memory changed after the review proposed this, so it can no longer be approved. {row.reason ?? "No reason given."}
        </p>
      ) : (
        <>
          <p className="mm-what mm-pad">
            <b>Why:</b> {row.reason ?? "No reason given."}
          </p>
          {row.note && (
            <p className="mm-what mm-pad0 mm-padx">
              <b>Note:</b> {row.note}
            </p>
          )}
          {row.change === "edit" && d && diff && (
            <>
              <p className="mm-what mm-pad0 mm-padx">
                <b>The change:</b> <span className="mm-key mm-key-r">red</span> is removed, <span className="mm-key mm-key-a">green</span> is added.
              </p>
              <div className="mm-padx">
                <TextDiff lines={diff} label="The proposed edit" />
              </div>
            </>
          )}
          {row.change === "merge" && (
            <p className="mm-what mm-pad" data-testid="review-merge">
              <b>Merge into:</b>{" "}
              {d?.target ? (
                <a className="mm-open mono" href={hashOf({ view: "memory", id: d.target.id })}>
                  {d.target.name || "the other memory"}
                </a>
              ) : (
                "a memory that is gone"
              )}
              . This memory would be replaced by it; nothing is deleted.
            </p>
          )}
          {row.change === "delete" && d?.current && (
            <div className="mm-quote mm-clamp" tabIndex={0} role="region" aria-label="The memory's text" /* NOSONAR S6845: a focusable scroll region, by design */>
              <div className="mm-body">
                <Md text={d.current.content.body} targets={linksOf(d.linkNames)} plain />
              </div>
            </div>
          )}
        </>
      )}
      {row.state === "requested" && row.requestId && (
        <p className="mm-what mm-pad" data-testid="review-requested">
          This is a project memory, so the proposal went to the maintainers of {projectName} as a request.{" "}
          <a className="btn sm" href={hashOf({ view: "requests", id: row.projectId, request: row.requestId })}>
            Open the request
          </a>
        </p>
      )}
      {row.state === "open" && row.kind === "project" && !mayApprove && !stale && (
        <p className="hint mm-pad" data-testid="review-maintainers">
          This is a project memory. A maintainer of {projectName} decides this proposal.
        </p>
      )}
      {(row.state === "approved" || row.state === "rejected") && (
        <p className="mm-what mm-pad" data-testid="review-decided">
          {row.state === "approved" ? "Approved" : "Rejected"} {row.decidedAt ? whenOf(row.decidedAt) : ""}.{row.decisionReason ? ` Reason: ${row.decisionReason}` : ""}
        </p>
      )}
      {row.state === "expired" && <p className="hint mm-pad">The run ended before this was decided, and the proposal expired.</p>}
      {mayDecide && (
        <div className="mm-decide">
          <div className="row2">
            {mayApprove && (
              <Tip bare className="mm-tipw" text={APPROVE_TIP[row.change] + (row.change === "edit" && row.kind === "project" ? " Members see it at once." : "")}>
                {(tip) => (
                  <button type="button" className={`btn${row.change === "delete" ? " bad" : ""}`} aria-haspopup="dialog" aria-describedby={tip} data-testid="review-approve" onClick={(e) => open("approve", e.currentTarget)}>
                    {row.change === "edit" ? "Approve edit…" : row.change === "flag" ? "Flag it…" : row.change === "merge" ? "Approve merge…" : "Approve delete…"}
                  </button>
                )}
              </Tip>
            )}
            {stale ? (
              <>
                <Tip bare className="mm-tipw" text="Removes the proposal. The memory stays as it is.">
                  {(tip) => (
                    <button type="button" className="btn" aria-describedby={tip} aria-disabled={busy ? "true" : undefined} data-testid="review-dismiss" onClick={() => void clear("dismiss")}>
                      Dismiss
                    </button>
                  )}
                </Tip>
                <Tip bare className="mm-tipw" text="The review looks at the current version and may propose again.">
                  {(tip) => (
                    <button type="button" className="btn" aria-describedby={tip} aria-disabled={busy ? "true" : undefined} data-testid="review-again" onClick={() => void clear("again")}>
                      Ask again
                    </button>
                  )}
                </Tip>
              </>
            ) : (
              <Tip bare className="mm-tipw" text={row.change === "flag" ? "Nothing is marked." : "The memory stays as it is."}>
                {(tip) => (
                  <button type="button" className="btn" aria-haspopup="dialog" aria-describedby={tip} data-testid="review-reject" onClick={(e) => open("reject", e.currentTarget)}>
                    Reject…
                  </button>
                )}
              </Tip>
            )}
          </div>
        </div>
      )}
      {asking === "approve" && (
        <ApproveDialog
          api={api}
          row={row}
          onClose={() => (setAsking(null), opener.current?.focus())}
          onDone={() => {
            setAsking(null);
            sayApproved(row, projectName);
            onDecided();
          }}
        />
      )}
      {asking === "reject" && (
        <RejectProposal
          api={api}
          row={row}
          onClose={() => (setAsking(null), opener.current?.focus())}
          onDone={() => {
            setAsking(null);
            raiseSaid({ id: "review-decided", title: "Rejected", text: "Nothing changed." });
            onDecided();
          }}
        />
      )}
    </section>
  );
}

/** What the approve button does, on its tip (the board's section 26). */
const APPROVE_TIP: Record<ReviewChange, string> = {
  edit: "The text changes as shown, as a new version made by the review and approved by you.",
  // Not the board's "possible duplicate": a flag proposal carries any reason, so the words must not name one.
  flag: "It is marked as flagged. Agents still get it, marked as flagged. Nothing is deleted.",
  merge: "The other memory replaces this one. Nothing is deleted.",
  delete: "The memory goes to Recently deleted, where you can restore it for 30 days. Agents stop getting it.",
};

/** The question before an approval, in the words of the board's section 27. */
const approveWords = (change: ReviewChange, name: string): { title: string; text: string; yes: string } =>
  ({
    edit: { title: "Approve this edit?", text: APPROVE_TIP.edit, yes: "Approve edit" },
    flag: { title: `Flag ${name}?`, text: APPROVE_TIP.flag, yes: "Flag it" },
    merge: { title: "Approve this merge?", text: APPROVE_TIP.merge, yes: "Approve merge" },
    delete: { title: `Delete ${name}?`, text: `It waits in Recently deleted, where you can restore it, until ${untilWord(Date.now())}.`, yes: "Approve delete" },
  })[change];

function ApproveDialog({ api, row, onClose, onDone }: { api: ReviewApi; row: ReviewProposal; onClose: () => void; onDone: () => void }) {
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const no = useRef<HTMLButtonElement>(null);
  const w = approveWords(row.change, row.name ?? "this memory");
  const go = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.approve(row.id);
      onDone();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="rv-ap-h" title={w.title} onClose={onClose} className="sm mm-form" wrapClass="adminv" role="alertdialog" describedBy="rv-ap-d" initialFocus={no}>
      <div className="sbody">
        <div className="callout mm-ask" id="rv-ap-d">
          <IconWarn className="wicon" />
          <p>{w.text}</p>
        </div>
        {err && (
          <div className="mm-ferr" role="alert" data-testid="review-approve-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className={row.change === "delete" ? "btn bad" : "btn pri"} disabled={busy} data-testid="review-approve-yes" onClick={() => void go()}>
          {w.yes}
        </button>
        <button ref={no} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Reject, with a reason of 1 to 200 characters, which the server requires and the review's run is told. */
function RejectProposal({ api, row, onClose, onDone }: { api: ReviewApi; row: ReviewProposal; onClose: () => void; onDone: () => void }) {
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const n = why.trim().length;
  const ok = n >= 1 && n <= REASON_MAX;
  const send = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await api.reject(row.id, why.trim());
      onDone();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="rv-rj-h" title="Reject this proposal?" sub={row.name ?? undefined} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <div className="f">
          <label htmlFor="rv-rj-why">Reason (required)</label>
          <textarea id="rv-rj-why" className="field mm-short-ta" rows={3} maxLength={REASON_MAX} value={why} data-testid="review-reject-reason" onChange={(e) => setWhy(e.target.value)} />
          <span className="hint mm-countline">
            <span className="mm-chars">
              {n} of {REASON_MAX} characters
            </span>
          </span>
        </div>
        {err && (
          <div className="mm-ferr" role="alert" data-testid="review-reject-err">
            <IconX />
            <span>{err}</span>
          </div>
        )}
        <p className="hint mm-nomargin">The memory stays as it is.</p>
      </div>
      <div className="sfoot">
        <button type="button" className="btn" data-testid="review-reject-yes" aria-disabled={ok && !busy ? undefined : "true"} onClick={() => void send()}>
          Reject proposal
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/**
 * On a project's page, for a maintainer: the flag proposals of the project's memories that wait for a maintainer, from every member's run (the project memory's edit, delete and merge are requests already, on the Requests page).
 * Shown only while one waits. A maintainer reads them as they read its requests: another person's personal memory is never in the list.
 */
export function MaintainerProposals({ api, projectId, projectName, rev }: { api: ReviewApi; projectId: number; projectName: string; rev: number }) {
  const [rows, setRows] = useState<ReviewProposal[]>([]);
  const load = useCallback(async () => {
    try {
      setRows((await api.proposals("open", 1, 25, projectId)).rows.filter((p) => p.change === "flag" && (p.state === "open" || p.state === "stale")));
    } catch {
      // Not shown when it cannot be read: the project's own page says what it can.
      setRows([]);
    }
  }, [api, projectId]);
  const reload = useLive(rev, load, `maintain|${projectId}`);
  const cleared = useFocusWhenGone(rows, MAINTAIN_FOCUS);
  if (rows.length === 0) return null;
  return (
    <Section id="rv-maint" title="Flag proposals waiting" help={`A member's review agent proposes that a project memory of ${projectName} is flagged. You decide it, and an approval is your own flag.`}>
      <div data-testid="maintainer-proposals">
        {rows.map((p) => (
          <Panel key={p.id} className="mm-card">
            <ProposalDetail
              api={api}
              row={p}
              maintainer
              projectName={projectName}
              onDecided={() => void reload()}
              onGone={() => (cleared(p.id), void reload())}
            />
          </Panel>
        ))}
      </div>
    </Section>
  );
}
