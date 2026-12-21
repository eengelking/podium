// A project's Requests page (#1404, SPEC 13.3 and 13.8, mockup/podium-align-project-requests.html sheets 1d, 3, 4a, 8 and 9), at #/me/memories/project/<id>/requests.
// - A maintainer (and an Admin who is a member, who acts as one) reads every request, pending or decided, searches and sorts them, opens one in a window with its diff, and approves it or rejects it with a reason of 10 to 200
//   characters. A request made from a version that is no longer current cannot be approved. The address and home folder path warning shows again before an approval.
// - A member reads their own requests only, with the version note.
// - An Admin who is not a member reads after a confirmation that names who is told, under a red notice that pings the server every 15 seconds while the page is open, and decides nothing.
// The text of a request is data: it is drawn as text nodes and never as markup.
import { useCallback, useEffect, useRef, useState } from "react";
import "./admin/admin.css";
import "./myMemories.css";
import { ConfirmReadDialog, ReadBanner } from "./admin/ToldRead";
import { useReadPingMs } from "./readPing";
import type { Sorting } from "./admin/adminApi";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { SortTh } from "./admin/SortTh";
import { IconBack, IconCheck, IconClock, IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { untilWord } from "./MemoryListDialogs";
import { codeOf, hashOf, raiseSaid, refusalOf, useLive } from "./memoriesView";
import { decidedWords, dayWords, diffOf, Findings, fromWords, KIND_LABEL, madeFrom, madeFromCell, reasonCount, TextDiff, titleOf } from "./requestParts";
import { ReasonCount } from "./MemorySections";
import { whenOf } from "./recordLines";
import { RespondError, type RequestDetail, type RequestList, type RequestLogRow, type RequestRow, type RequestsApi } from "./respondApi";

const REASON_MIN = 10;
const REASON_MAX = 200;

/** What a refusal of the requests' routes says, in words that say what went wrong and what to try. The route's own words when it has them. */
export function requestRefusal(e: unknown): string {
  const code = codeOf(e);
  if (code === "stale-request") return "Not approved. This request is out of date. The memory changed after it was sent. Reject it, and the sender can send it again.";
  if (code === "not-found") return "That request is not found. It may have been decided or removed. Reload the list.";
  if (code === "not-recorded") return `${refusalOf(e)} Try again in a moment.`;
  return refusalOf(e);
}

/** The project a confirmation is about: the server names it in the refusal's body. */
function projectOf(e: unknown): string {
  const p = e instanceof RespondError ? e.body.project : undefined;
  return typeof p === "object" && p !== null && typeof (p as { name?: unknown }).name === "string" ? (p as { name: string }).name : "this project";
}

/** The state of a request in the list: a shape, a word and a colour. */
export function StatePill({ r }: { r: RequestRow }) {
  if (r.stale) {
    return (
      <span className="badge serious">
        <IconWarn />
        Out of date
      </span>
    );
  }
  return (
    <span className="badge soon">
      <IconClock />
      Pending
    </span>
  );
}

/** What the request holds that a person should check, in a few words: "Address, path". */
export function FindingPill({ r }: { r: RequestRow }) {
  const w = r.warnings;
  if (!w || (w.address === 0 && w.path === 0)) return null;
  const words = [w.address > 0 ? "Address" : "", w.path > 0 ? "path" : ""].filter(Boolean).join(", ");
  return (
    <span className="badge serious">
      <IconWarn />
      {words}
    </span>
  );
}

export function ResultPill({ r }: { r: RequestRow }) {
  if (r.state === "approved")
    return (
      <span className="badge off">
        <IconCheck />
        Approved
      </span>
    );
  if (r.state === "stale")
    return (
      <span className="badge serious">
        <IconWarn />
        Out of date
      </span>
    );
  return (
    <span className="badge off">
      <IconX />
      {r.state === "withdrawn" ? "Withdrawn" : "Rejected"}
    </span>
  );
}

interface Props {
  api: RequestsApi;
  projectId: number;
  /** The project's name when the page knows it before the list answers (a member's overview does). */
  projectName: string | null;
  /** The signed-in person's name, for the confirmation an Admin who is not a member answers. */
  meName: string;
  /** The signed-in person's id, to mark their own line in "Who can decide this". */
  meId: number | null;
  admin: boolean;
  rev: number;
  now: number;
  /** The request opened in its window. */
  open?: string;
  /** Where Stop reading and Cancel go. */
  leave: () => void;
}

export function RequestsPage(props: Props) {
  const { api, projectId } = props;
  const [tab, setTab] = useState<"pending" | "decided">("pending");
  const [q, setQ] = useState("");
  const [by, setBy] = useState<Sorting>({ sort: "sent", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<RequestList | null>(null);
  const [err, setErr] = useState("");
  /** The confirmation an Admin who is not a member answers: the server's words, and the project it is about. */
  const [need, setNeed] = useState<{ words: string; project: string } | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  /** A member has no tabs: what they sent is asked for in every state, so a decided one stays in their list. Known once the server has said who is reading. */
  const [isMember, setIsMember] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await api.list(projectId, { state: isMember ? "all" : tab, q: q.trim(), sort: by.sort, dir: by.dir, page, pageSize, confirm: confirmed });
      if (r.role === "member" && !isMember) {
        setIsMember(true);
        return;
      }
      setData(r);
      setNeed(null);
      setErr("");
    } catch (e) {
      if (codeOf(e) === "confirm") setNeed({ words: refusalOf(e), project: projectOf(e) });
      else setErr(requestRefusal(e));
    }
  }, [api, projectId, tab, q, by, page, pageSize, confirmed, isMember]);
  const reload = useLive(props.rev, load, `${tab}|${q}|${by.sort}|${by.dir}|${page}|${pageSize}|${confirmed}|${isMember}`);

  // An Admin who is not a member keeps the maintainers' notice alive while the page is open: a ping every 15 seconds, and never for a read nobody is told of.
  const reading = data?.role === "reader";
  // While a request's window is open the ping names it, so the member who sent it keeps seeing that it is being read.
  const ping = useRef(() => api.reading(projectId, props.open));
  ping.current = () => api.reading(projectId, props.open);
  const every = useReadPingMs();
  useEffect(() => {
    if (!reading) return;
    const id = setInterval(() => void ping.current().catch(() => undefined), every);
    return () => clearInterval(id);
  }, [reading, every]);

  // An Admin who is not a member has no project in their own list: the confirmation names it.
  const name = data?.project.name ?? props.projectName ?? need?.project ?? "this project";
  const back = (
    <a className="back mm-backrow" href={props.admin && data?.role === "reader" ? "#/admin/projects" : hashOf({ view: "project", id: projectId })}>
      <IconBack /> {data?.role === "reader" ? "Back" : name}
    </a>
  );
  const heading = <h1 className="vh">Requests to {name}</h1>;

  if (need !== null && !data) {
    return (
      <>
        {back}
        {heading}
        <ConfirmRead words={need.words} meName={props.meName} project={name} onYes={() => setConfirmed(true)} onClose={props.leave} />
      </>
    );
  }
  if (!data) {
    return (
      <>
        {back}
        {err ? (
          <>
            {heading}
            <div className="errbox" role="alert">
              {err}
            </div>
          </>
        ) : (
          <>
            {heading}
            <p className="hint mm-pad">Loading…</p>
          </>
        )}
      </>
    );
  }

  const maintainerView = data.role !== "member";
  const choose = (next: "pending" | "decided") => {
    setTab(next);
    setBy(next === "pending" ? { sort: "sent", dir: "desc" } : { sort: "decided", dir: "desc" });
    setPage(1);
  };
  const close = () => {
    window.location.hash = hashOf({ view: "requests", id: projectId });
  };

  return (
    <>
      {back}
      {reading && (
        <ReadBanner
          words={`Reading ${name}'s requests as an Admin who is not a member. You cannot decide them.`}
          who="Its maintainers are told while you read, in the console and in their session, and a line stays in the project's record."
          onStop={props.leave}
        />
      )}
      <PageHeader
        title={maintainerView ? `Requests to ${name}` : `Your requests to ${name}`}
        lead={maintainerView ? "Members and their agents ask for changes here. You decide them. Nothing changes until you approve." : "What you and your agents asked the maintainers to change. Nothing changes until a maintainer approves."}
      />
      {props.admin && data.role === "maintainer" && (
        <p className="hint" role="note">
          You act as a maintainer, because you are a member. Each decision is a line in the Admin log.
        </p>
      )}
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {maintainerView ? (
        <Panel>
          <div className="tool">
            <div className="f">
              <span className="lab" aria-hidden="true">
                Show
              </span>
              <span className="seg" role="group" aria-label="Show requests">
                <button type="button" aria-pressed={tab === "pending"} onClick={() => choose("pending")}>
                  Pending {data.counts.pending}
                </button>
                <button type="button" aria-pressed={tab === "decided"} onClick={() => choose("decided")}>
                  Decided {data.counts.decided}
                </button>
              </span>
            </div>
            <div className="f grow">
              <label htmlFor="rq-q">Search requests</label>
              <input id="rq-q" className="field" type="search" value={q} placeholder="A memory name or a person" onChange={(e) => (setQ(e.target.value), setPage(1))} />
            </div>
          </div>
          {data.rows.length === 0 ? (
            <Empty tab={tab} q={q.trim()} name={name} onClear={() => setQ("")} mine={false} />
          ) : (
            <div className="mm-tbox">
              <div className="tw2">
                <table className="ptab mm-list mm-fixed" data-testid="requests-table" data-tab={tab}>
                  <caption className="vh">{tab === "pending" ? "Pending requests" : "Decided requests"}</caption>
                  <colgroup>
                    <col />
                    <col className="mm-w130" />
                    <col className="mm-w90" />
                    <col className={tab === "pending" ? "mm-w90" : "mm-w110"} />
                    <col className={tab === "pending" ? "mm-w100" : "mm-w130"} />
                    <col className="mm-w130" />
                  </colgroup>
                  <thead>
                    <tr>
                      <SortTh label="Memory" k="memory" by={by} onSort={(n) => (setBy(n), setPage(1))} />
                      <SortTh label="From" k="from" by={by} onSort={(n) => (setBy(n), setPage(1))} />
                      <SortTh label="Kind" k="kind" by={by} onSort={(n) => (setBy(n), setPage(1))} />
                      {tab === "pending" ? <SortTh label="Made from" k="madeFrom" by={by} onSort={(n) => (setBy(n), setPage(1))} /> : <SortTh label="Result" k="state" by={by} onSort={(n) => (setBy(n), setPage(1))} />}
                      {tab === "pending" ? <SortTh label="Sent" k="sent" by={by} onSort={(n) => (setBy(n), setPage(1))} /> : <SortTh label="Decided by" k="decidedBy" by={by} onSort={(n) => (setBy(n), setPage(1))} />}
                      {tab === "pending" ? <SortTh label="State" k="state" by={by} onSort={(n) => (setBy(n), setPage(1))} /> : <SortTh label="Decided" k="decided" by={by} onSort={(n) => (setBy(n), setPage(1))} />}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.id} data-row={r.id}>
                        <td className="mm-c name" data-l="Memory">
                          <button type="button" className="mm-open mono" aria-haspopup="dialog" onClick={() => (window.location.hash = hashOf({ view: "requests", id: projectId, request: r.id }))}>
                            {r.name ?? "a memory"}
                          </button>
                        </td>
                        <td className="mm-c" data-l="From">
                          {fromWords(r)}
                        </td>
                        <td className="mm-c" data-l="Kind">
                          {KIND_LABEL[r.action]}
                        </td>
                        {tab === "pending" ? (
                          <>
                            <td className="mm-c" data-l="Made from">
                              {madeFromCell(r)}
                            </td>
                            <td className="mm-c" data-l="Sent">
                              {dayWords(r.createdAt)}
                            </td>
                            <td className="mm-c" data-l="State">
                              <StatePill r={r} /> <FindingPill r={r} />
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="mm-c" data-l="Result">
                              <ResultPill r={r} />
                            </td>
                            <td className="mm-c" data-l="Decided by">
                              {decidedWords(r)}
                            </td>
                            <td className="mm-c" data-l="Decided">
                              {r.decidedAt === null ? "" : dayWords(r.decidedAt)}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager id="rq-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
            </div>
          )}
        </Panel>
      ) : (
        <MemberList api={api} data={data} onChanged={() => void reload()} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
      )}
      {props.open && (
        <RequestWindow
          key={props.open}
          api={api}
          id={props.open}
          role={data.role}
          project={name}
          meId={props.meId}
          confirm={confirmed}
          onClose={close}
          onDecided={() => {
            close();
            void reload();
          }}
          onStale={() => void reload()}
        />
      )}
    </>
  );
}

export function Empty({ tab, q, name, onClear, mine }: { tab: "pending" | "decided"; q: string; name: string; onClear: () => void; mine: boolean }) {
  if (q !== "")
    return (
      <div className="none">
        <b>No request matches "{q}".</b>
        <p className="hint">
          Search a memory name or a person.{" "}
          <button type="button" className="btn sm" onClick={onClear}>
            Clear search
          </button>
        </p>
      </div>
    );
  if (mine)
    return (
      <div className="none">
        <b>You have not sent a request to {name}.</b>
        <p className="hint">Open a project memory and choose Suggest a change, or submit one of your own memories to the project.</p>
      </div>
    );
  return tab === "pending" ? (
    <div className="none">
      <b>No requests are waiting.</b>
      <p className="hint">A member sends one from a project memory's page, with Suggest a change.</p>
    </div>
  ) : (
    <div className="none">
      <b>No request has been decided yet.</b>
      <p className="hint">Approved and rejected requests are listed here.</p>
    </div>
  );
}

/** A member's own requests: what each is, where it stands, and the version note when the memory moved on. */
function MemberList({ api, data, onChanged, onPage, onSize }: { api: RequestsApi; data: RequestList; onChanged: () => void; onPage: (page: number) => void; onSize: (size: number) => void }) {
  const [err, setErr] = useState("");
  const words = (r: RequestRow): string => {
    const sent = `${KIND_LABEL[r.action]}, sent ${dayWords(r.createdAt)}`;
    if (r.state === "open") return r.action === "add" ? `${sent}.` : `${sent}, made from ${madeFrom(r).toLowerCase()}.`;
    const by = r.decidedAt === null ? "" : `, decided ${dayWords(r.decidedAt)} by ${decidedWords(r)}`;
    return `${sent}${by}.`;
  };
  const withdraw = async (r: RequestRow) => {
    try {
      await api.withdraw(r.id);
      raiseSaid({ id: "request-withdrawn", title: "Withdrawn", text: "Nothing was changed." });
      onChanged();
    } catch (e) {
      setErr(requestRefusal(e));
    }
  };
  return (
    <Panel>
      <div className="mm-pad mm-headrow">
        <h2 className="mm-h3 mm-nomargin">Your requests to {data.project.name}</h2>
      </div>
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {data.rows.length === 0 ? (
        <Empty tab="pending" q="" name={data.project.name} onClear={() => undefined} mine />
      ) : (
        <ul className="mm-rows" data-testid="my-requests">
          {data.rows.map((r) => (
            <li key={r.id}>
              <div className="mm-rmain">
                <span className="mm-rname">{r.name ?? "a memory"}</span>
                <span className="sub">{words(r)}</span>
                {r.stale && (
                  <span className="mm-warnline">
                    <IconWarn />
                    Your request was made from {madeFrom(r).toLowerCase()}, and the memory has moved on. A maintainer can reject it but not approve it. Send it again from the current version.
                  </span>
                )}
                {r.state === "rejected" && r.decisionReason && <span className="sub">Reason: {r.decisionReason}</span>}
              </div>
              <span className="mm-acts mm-bare">
                {r.state === "open" && !r.stale && (
                  <>
                    <span className="badge soon">
                      <IconClock />
                      Waiting for a maintainer
                    </span>
                    <button type="button" className="btn sm" aria-label={`Withdraw the request for ${r.name ?? "a memory"}`} onClick={() => void withdraw(r)}>
                      Withdraw
                    </button>
                  </>
                )}
                {r.stale && (
                  <>
                    <span className="badge serious">
                      <IconWarn />
                      Out of date
                    </span>
                    {r.memoryId && (
                      <a className="btn sm" href={hashOf({ view: "memory", id: r.memoryId })}>
                        Send again from {r.currentVersionNumber ? `version ${r.currentVersionNumber}` : "the current version"}
                      </a>
                    )}
                  </>
                )}
                {r.state !== "open" && !r.stale && <ResultPill r={r} />}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data.rows.length > 0 && <Pager id="rq-mine-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={onPage} onSize={onSize} />}
    </Panel>
  );
}

/**
 * The confirmation an Admin who is not a member answers before anything is read: the Admin read dialog of Admin > Memories, with the server's own sentence from the 409 and the project it names. The two lines of "What they see"
 * are the notice the maintainers get, in the console and in their session; who is told, and whether any has a live session, is in the server's sentence.
 */
function ConfirmRead({ words, meName, project, onYes, onClose }: { words: string; meName: string; project: string; onYes: () => void; onClose: () => void }) {
  const line = `${meName}, an Admin, is reading ${project}'s requests.`;
  return (
    <ConfirmReadDialog
      id="rq-confirm"
      title={`Read ${project}'s requests?`}
      text={words.replace(/ Send the request again with confirm=1 once you have said yes\.$/, "")}
      confirm={{ who: { names: [], more: 0 }, console: line, reporter: line, sessions: 0, empty: false, noSession: false }}
      yes="Read the requests"
      noun="request text"
      onYes={onYes}
      onClose={onClose}
    />
  );
}

const OFF_WORDS = (code: string | null, project: string, current: number | null | undefined): string => {
  switch (code) {
    case "out-of-date":
      return current ? `Off: the memory moved to version ${current}.` : "Off: the memory moved on after this request was made.";
    case "not-a-member":
      return `Off: you are not a member of ${project}, so you cannot add or update its memories. A maintainer decides.`;
    case "own-request":
      return "Off: an agent never decides a request that its own person sent.";
    default:
      return "Off: only a maintainer of the project decides a request.";
  }
};

/** One request opened: what it asks for, the diff, the warning again before an approval, who can decide it, and Approve and Reject. */
export function RequestWindow({ api, id, role, project: named, meId, confirm, countBar, onClose, onDecided, onStale }: { api: RequestsApi; id: string; role: RequestList["role"]; project?: string; meId: number | null; confirm: boolean; /** The count under Reject's reason as the board of My memories draws it (#1680): "54 of 200 characters". */ countBar?: boolean; onClose: () => void; onDecided: () => void; onStale: () => void }) {
  const [d, setD] = useState<RequestDetail | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [compare, setCompare] = useState(false);
  const opener = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      const got = await api.get(id, confirm);
      setD(got);
      setErr("");
      // The sender opened their own request: the notice of its outcome is closed for good.
      if (got.request.mine && got.request.state !== "open") void api.seen(id).catch(() => undefined);
    } catch (e) {
      setErr(requestRefusal(e));
    }
  }, [api, id, confirm]);
  useEffect(() => {
    void load();
  }, [load]);

  const r = d?.request;
  const project = named ?? d?.project.name ?? "this project";
  const sender = r?.requester.name ?? "the sender";
  const approve = async () => {
    if (!d || !r) return;
    setBusy(true);
    try {
      await api.approve(r.id, r.baseVersion ?? undefined);
      const name = r.name ?? "the memory";
      raiseSaid(
        r.action === "remove"
          ? { id: "request-decided", title: "Request approved: removed", text: `${name} is in Recently deleted until ${untilWord(Date.now())}. ${sender} is told.` }
          : { id: "request-decided", title: "Request approved", text: `Members see the new version of ${name}. ${sender} is told.` },
      );
      onDecided();
    } catch (e) {
      // The window is read again, so a request that went out of date shows as one, and the words of the refusal stay above it.
      await load();
      setErr(requestRefusal(e));
      if (codeOf(e) === "stale-request") onStale();
    } finally {
      setBusy(false);
    }
  };
  const mayDecide = !!d && d.canDecide && !d.request.stale;
  const diff = d ? diffOf(d.request, d.proposed, d.base, d.current?.content ?? null) : null;
  const decidable = role !== "member";
  const approveWhy = d && !mayDecide ? OFF_WORDS(d.request.stale ? "out-of-date" : d.reasons.approve, project, d.request.currentVersionNumber) : "";

  return (
    <>
      <Modal
        titleId="rq-title"
        title={r ? titleOf(r) : "Request"}
        sub={r ? `From ${fromWords(r)}, sent ${dayWords(r.createdAt)}, made from ${r.action === "add" ? "nothing (a new memory)" : madeFrom(r).toLowerCase()}` : undefined}
        className="sm mm-rm mm-form"
        wrapClass="adminv"
        onClose={onClose}
      >
        <div className="sbody">
          {err && (
            <div className="mm-ferr" role="alert">
              <IconX />
              <span>{err}</span>
            </div>
          )}
          {!d && !err && <p className="hint">Loading…</p>}
          {d && r && (
            <>
              {r.stale && (
                <div className="callout mm-ask" data-testid="request-stale">
                  <IconWarn className="wicon" />
                  <p>
                    <b>This request is out of date.</b> It was made from {madeFrom(r).toLowerCase()}, and the memory {r.currentVersionNumber ? `is now version ${r.currentVersionNumber}${d.currentBy ? ` (${d.currentBy.name}, ${dayWords(d.currentBy.t)})` : ""}` : "has moved on"}. A request from an old version cannot be approved, because you would be deciding on text {sender} never saw. Reject it, and {sender} can send it again from {versionWords(r)}.
                  </p>
                </div>
              )}
              {/* An open request that is out of date is drawn without its Kind and Why (board 3d). */}
              {!(r.stale && r.state === "open") && (
              <dl className="kv">
                <div className="kvrow">
                  <dt>Kind</dt>
                  <dd>{kindSentence(r, project)}</dd>
                </div>
                {r.requestReason && (
                  <div className="kvrow">
                    <dt>Why</dt>
                    <dd>{r.requestReason}</dd>
                  </div>
                )}
                {r.state !== "open" && (
                  <div className="kvrow">
                    <dt>Result</dt>
                    <dd>
                      <ResultPill r={r} /> {decidedWords(r)}
                      {r.decisionReason ? `. Reason: ${r.decisionReason}` : ""}
                    </dd>
                  </div>
                )}
              </dl>
              )}
              {r.action === "link" ? (
                <div>
                  <div className="lab mm-lab">What changes</div>
                  <p className="mm-nomargin" data-testid="request-link">
                    {r.targetMemory ? <a href={hashOf({ view: "memory", id: r.targetMemory })}>The other memory</a> : "Another memory"} {r.linkKind === "supersedes" ? "replaces" : "relates to"} <span className="mm-code">{r.name ?? "this memory"}</span>, both of them current versions.
                  </p>
                </div>
              ) : (
                diff && (
                  <div>
                    <div className="lab mm-lab">{diffTitle(r, d.base !== null)}</div>
                    <TextDiff lines={diff} label={`Diff: ${r.action}`} />
                  </div>
                )
              )}
              {r.stale && d.current && d.base && (
                <p className="mm-nomargin">
                  <button type="button" className="btn sm" aria-expanded={compare} onClick={() => setCompare(!compare)}>
                    Compare with {r.currentVersionNumber ? `version ${r.currentVersionNumber}` : "the current version"}
                  </button>
                </p>
              )}
              {compare && d.base && d.current && <TextDiff lines={diffOf({ action: "update" }, d.current.content, d.base, null) ?? []} label="Diff: the version it was made from to the current one" />}
              <Findings warnings={d.warnings} subject="The proposed text" reader="Every member and their agents will read it. Check that you want them in the memory." />
              {decidable && r.state === "open" && !r.stale && d.deciders.length > 0 && (
                <div>
                  <h3 className="mm-h3 mm-lab" id="rq-deciders-h">
                    Who can decide this
                  </h3>
                  <Panel>
                    <ul className="mm-rows" data-testid="deciders" aria-labelledby="rq-deciders-h">
                      {d.deciders.map((x) => (
                        <li key={`${x.person}|${x.agent ?? ""}`}>
                          <div className="mm-rmain">
                            <span>
                              {x.agent === null ? `${x.person}${meId !== null && x.personId === meId ? " (you)" : ""}` : `${x.person}'s agent on ${x.agent}`}
                            </span>
                            {x.may ? (
                              <span className="sub">{x.why || (x.agent === null ? "A person. Decides in the console." : `An approval is logged with the agent and ${x.person}.`)}</span>
                            ) : (
                              <span className="mm-warnline">
                                <IconWarn />
                                Cannot decide: {x.why}.
                              </span>
                            )}
                          </div>
                          {x.may && (
                            <span className="badge off">
                              <IconCheck />
                              May decide
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </Panel>
                </div>
              )}
              {d.log && d.log.length > 0 && <RequestLog rows={d.log} />}
            </>
          )}
        </div>
        {d && r && (
          <div className="sfoot">
            {decidable && r.state === "open" && (
              <>
                <button type="button" className="btn pri" aria-disabled={mayDecide && !busy ? undefined : "true"} aria-describedby={mayDecide ? undefined : "rq-why-off"} onClick={() => mayDecide && !busy && void approve()}>
                  Approve
                </button>
                <button
                  type="button"
                  className="btn"
                  aria-haspopup="dialog"
                  aria-disabled={role === "reader" ? "true" : undefined}
                  aria-describedby={role === "reader" ? "rq-why-off" : undefined}
                  onClick={(e) => {
                    if (role === "reader") return;
                    opener.current = e.currentTarget;
                    setRejecting(true);
                  }}
                >
                  Reject…
                </button>
                {!mayDecide && (
                  <span className="hint mm-nomargin" id="rq-why-off">
                    {approveWhy}
                  </span>
                )}
              </>
            )}
            <span className="grow" />
            <button type="button" className="btn" onClick={onClose}>
              Close
            </button>
          </div>
        )}
      </Modal>
      {rejecting && r && (
        <RejectDialog
          api={api}
          request={r}
          countBar={countBar}
          onClose={() => (setRejecting(false), opener.current?.focus())}
          onDone={() => {
            setRejecting(false);
            raiseSaid({ id: "request-decided", title: "Request rejected", text: `${sender} is told, and reads your reason. ${r.name ?? "The memory"} is not touched.` });
            onDecided();
          }}
        />
      )}
    </>
  );
}

/** What the diff is of: against the version a stale request was made from when the server sent it, else against the memory now. */
function diffTitle(r: RequestRow, hasBase: boolean): string {
  if (!r.stale) return "What changes";
  if (!hasBase) return "What it asked for, against the memory now";
  return `What it asked for, against ${r.baseVersionNumber ? `version ${r.baseVersionNumber}` : "the version it was made from"}`;
}

/** "version 7" when the server says which the memory is at, else in words. */
const versionWords = (r: RequestRow): string => (r.currentVersionNumber ? `version ${r.currentVersionNumber}` : "the current version");

const LOG_OUTCOME: Record<RequestLogRow["outcome"], { badge: string; icon: typeof IconCheck; word: string }> = {
  sent: { badge: "soon", icon: IconClock, word: "Sent" },
  approved: { badge: "off", icon: IconCheck, word: "Approved" },
  rejected: { badge: "off", icon: IconX, word: "Rejected" },
  stale: { badge: "serious", icon: IconWarn, word: "Out of date" },
  withdrawn: { badge: "off", icon: IconX, word: "Withdrawn" },
};

/** What a line of a request's log says: what was asked when it was sent, then what the outcome did. */
export function requestLogWhat(x: RequestLogRow): string {
  if (x.outcome === "sent") return x.fromVersion === null ? KIND_LABEL[x.action] : `${KIND_LABEL[x.action]} from version ${x.fromVersion}`;
  if (x.outcome === "rejected") return x.reason ? `Reason: ${x.reason}` : "";
  if (x.toVersion !== null) return `Memory is now version ${x.toVersion}`;
  return "";
}

/** "Log of this request" (#1680, board sheet 4b): sent, noticed out of date, then how it ended, oldest first, with who and the agent when one acted. */
function RequestLog({ rows }: { rows: readonly RequestLogRow[] }) {
  return (
    <Panel>
      <h3 className="mm-h3 mm-pad mm-nomargin">Log of this request</h3>
      {/* A table in the window (board 4b), stacked only on a narrow screen. */}
      <div className="tw2">
        <table className="ptab mm-list mm-fixed mm-cards" data-testid="request-log">
          <caption className="vh">Log of this request</caption>
          <colgroup>
            <col className="mm-w130" />
            <col className="mm-w120" />
            <col />
            <col className="mm-w130" />
            <col className="mm-w110" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Outcome</th>
              <th scope="col">What</th>
              <th scope="col">Person</th>
              <th scope="col">Agent</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((x, i) => {
              const { badge, icon: Icon, word } = LOG_OUTCOME[x.outcome];
              return (
                <tr key={i}>
                  <td className="mm-c" data-l="When">
                    {whenOf(x.t)}
                  </td>
                  <td className="mm-c" data-l="Outcome">
                    <span className={`badge ${badge}`}>
                      <Icon />
                      {word}
                    </span>
                  </td>
                  <td className="mm-c name" data-l="What">
                    {requestLogWhat(x)}
                  </td>
                  <td className="mm-c name" data-l="Person">
                    {x.person ?? ""}
                  </td>
                  <td className="mm-c name" data-l="Agent">
                    {x.agentName ?? ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function kindSentence(r: RequestRow, project: string): string {
  switch (r.action) {
    case "add":
      return r.sourceMemory ? `Add a memory to ${project}, as a copy of ${r.requester.name}'s own memory` : `Add a memory to ${project}`;
    case "update":
      return `Update a memory of ${project}`;
    case "remove":
      return `Remove a memory of ${project}. Approving moves it to Recently deleted.`;
    default:
      return `Link two memories of ${project}`;
  }
}

/** Reject, with a reason that is required: 10 to 200 characters, so nobody types "N/A". The sender reads it. */
function RejectDialog({ api, request, countBar, onClose, onDone }: { api: RequestsApi; request: RequestRow; countBar?: boolean; onClose: () => void; onDone: () => void }) {
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const n = why.trim().length;
  const ok = n >= REASON_MIN && n <= REASON_MAX;
  const sender = request.requester.name;
  const send = async () => {
    if (!ok || busy) return;
    setBusy(true);
    try {
      await api.reject(request.id, why.trim());
      onDone();
    } catch (e) {
      setErr(requestRefusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="rj-title" title="Reject this request?" sub={`${KIND_LABEL[request.action]} ${request.name ?? "a memory"}, from ${sender}`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <div className="f">
          <label htmlFor="rj-why">Reason (required)</label>
          <textarea id="rj-why" className="field mm-short-ta" rows={3} maxLength={REASON_MAX} value={why} aria-invalid={why !== "" && !ok ? "true" : undefined} aria-describedby={`rj-n${why !== "" && !ok ? " rj-err" : ""}`} onChange={(e) => setWhy(e.target.value)} />
          <span className="hint mm-countline">
            {countBar ? (
              <span id="rj-n">
                <ReasonCount len={n} min={REASON_MIN} max={REASON_MAX} />
              </span>
            ) : (
              <span id="rj-n" className={`mm-chars${why !== "" && !ok ? " bad" : ""}`}>
                {reasonCount(n, REASON_MIN, REASON_MAX)}
              </span>
            )}
          </span>
          {why !== "" && !ok && (
            <p className="mm-ferr" id="rj-err" role="alert">
              <IconWarn />
              Say why in at least {REASON_MIN} characters. {sender} reads it.
            </p>
          )}
        </div>
        {err && (
          <div className="mm-ferr" role="alert">
            <IconX />
            <span>{err}</span>
          </div>
        )}
        <p className="hint mm-nomargin">{sender} is told here and in their session. Their own memory is not touched.</p>
      </div>
      <div className="sfoot">
        <button type="button" className="btn" aria-disabled={ok && !busy ? undefined : "true"} aria-describedby={ok ? undefined : "rj-n"} onClick={() => void send()}>
          Reject request
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

