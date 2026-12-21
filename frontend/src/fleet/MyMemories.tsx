// My memories (#1402, SPEC 13.8, mockup/podium-my-memories.html): the console page where a signed-in person sees and looks after what their agents remember. It opens on their projects and Global, lists each with its filters and
// sort, opens one memory, and has Recently deleted, their own log and, for a maintainer who is not an Admin, the project's log. It asks only gated routes, on opening and when the stream's content-free `brain` counter moves
// (at most once a second); nothing asks on a timer. The page shows what the person may read and nothing else, and the text of a memory is drawn as text.
import { useCallback, useEffect, useState, type ReactElement, type ReactNode } from "react";
import "./admin/admin.css";
import "./myMemories.css";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { Blank } from "./components/Blank";
import { MemoryListPage, type ProjectInfo } from "./MemoryList";
import { MemoryPage } from "./MemoryPage";
import { ProjectLogPage } from "./ProjectLog";
import { dayOf, daysLeft, deletedBy, deletedWhy, hashOf, plural, raiseRestored, refusalOf, restoreTip, useLive, useMemoriesView, type MemoriesView } from "./memoriesView";
import { Tip } from "./components/Tip";
import { RequestsPage } from "./RequestsPage";
import { Overview, requestsTarget } from "./OverviewPage";
import { noNeeds, totalOf, type Needs } from "./overviewModel";
import { OFFER_ACT_WORDS } from "./recordLines";
import { InboxPage, useInboxCount } from "./OfferPages";
import { ReviewerSettingsPage, ReviewPage, useReviewCount } from "./ReviewPages";
import { ImportPage } from "./ImportPage";
import { ConflictsPage, PausedPage, useSyncCounts } from "./SyncPages";
import { brainSwitchesApi, offersApi, requestsApi, reviewApi, syncApi, type AccessNoticesApi, type BrainSwitchesApi, type MemoriesApi, type MemoryListRow, type MemoryLogEntry, type MemoryOverview, type OffersApi, type RequestsApi, type ReviewApi, type SyncApi } from "./respondApi";
import { ADMIN } from "./people";
import type { RespondMe } from "./types";

const ACT_WORDS: Record<string, string> = {
  create: "Created", change: "Changed", open: "Opened", vote: "Voted on", flag: "Flagged", delete: "Moved to Recently deleted", purge: "Purged", link: "Linked", request: "Asked for a change to", approval: "Approved a change to",
  rejection: "Rejected a change to", search: "Searched", "session-load": "Loaded a session with",
  ...OFFER_ACT_WORDS,
};

interface Props {
  me: RespondMe | null;
  /** The Admin's Brain flag. */
  brainOn: boolean;
  api: MemoriesApi;
  /** The project requests, flags and asks to maintain (#1404). */
  requests?: RequestsApi;
  /** The first syncs, paused syncs and conflicts of the sync of memory files (#1411). */
  sync?: SyncApi;
  /** The reviewer a project member runs by hand (#1407). */
  review?: ReviewApi;
  /** The memories offered to one member (#1405). */
  offers?: OffersApi;
  /** The person's machines and their brain switches, which say whether the brain is on anywhere (#1673). */
  brainAccess?: Pick<BrainSwitchesApi, "access">;
  access: Pick<AccessNoticesApi, "record">;
  /** The stream's `brain` counter and `access-notices` counter. */
  rev: number;
  accessRev: number;
  now: number;
  notice?: string | null;
}

export function MyMemoriesPage(props: Props) {
  const { me, brainOn, api } = props;
  const view = useMemoriesView();
  const person = me?.signedIn === true && me.name !== null && me.name.toLowerCase() !== ADMIN.toLowerCase();
  const [overview, setOverview] = useState<MemoryOverview | null>(null);
  const [err, setErr] = useState("");
  const loadOverview = useCallback(async () => {
    if (!person || !brainOn) return;
    try {
      setOverview(await api.overview());
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, person, brainOn]);
  // The Admin's flag arrives with the stream a moment after the page opens: the page reads again when it does, and not only when the counter next moves.
  useLive(props.rev, loadOverview, `${person}|${brainOn}`);
  const sync = props.sync ?? syncApi;
  const waiting = useSyncCounts(sync, props.rev, person && brainOn);
  const reviewCount = useReviewCount(props.review ?? reviewApi, props.rev, person && brainOn);
  const inboxCount = useInboxCount(props.offers ?? offersApi, props.rev, person && brainOn);
  const off = useBrainOff(props.brainAccess ?? brainSwitchesApi, props.rev, person && brainOn);
  // What waits on the person: the server counts the requests, and the five pages that count their own rows keep their live counts (the Overview and the menu show the same numbers).
  const needs: Needs = { ...noNeeds, requests: overview?.needs?.requests ?? 0, offers: inboxCount, conflicts: waiting.conflicts, imports: waiting.imports, paused: waiting.paused, review: reviewCount };
  needs.total = totalOf(needs);

  let body;
  if (!me) body = <p className="hint">Loading…</p>;
  else if (!me.signedIn) body = <Blank title="Sign in to see your memories">Use Sign in at the top right, with your username and token.</Blank>;
  else if (!person) body = <Blank title="The admin secret has no memories">It belongs to no one, so there is nothing of its own to show. Sign out, then sign in with your own name and token.</Blank>;
  else if (!brainOn) body = <Blank title="The brain is off">An Admin has turned the brain off for this server, so nothing is saved or shown here.</Blank>;
  else if (err && !overview) body = <div className="errbox" role="alert">Could not load your memories: {err}</div>;
  else if (!overview) body = <p className="hint">Loading…</p>;
  else body = <Body {...props} view={view} overview={overview} needs={needs} off={off} admin={me.admin} meId={me.id} meName={me.name ?? ""} refresh={loadOverview} />;

  return (
    <main className="adminv" aria-label="My memories">
      {props.notice && (
        <div className="callout notice" role="status">
          <div>{props.notice}</div>
        </div>
      )}
      {person && brainOn && overview ? (
        <div className="shell">
          <Nav view={view} overview={overview} needs={needs} />
          <div className="apage">
            <div className="apage-in">
              {overview.indexing === true && (
                <div className="panel">
                  <div className="warnbar" role="status" data-testid="reindexing">
                    <span className="tx">
                      <b>The brain is being re-indexed.</b> Search is back shortly. Every list still shows all its memories.
                    </span>
                  </div>
                </div>
              )}
              {body}
            </div>
          </div>
        </div>
      ) : (
        <div className="apage">
          {/* Every view of the page has its own heading; only a page with no view (signed out, loading, refused) needs this one, so there is one h1 on any page. */}
          <h1 className="vh">My memories</h1>
          <div className="apage-in">{body}</div>
        </div>
      )}
    </main>
  );
}

/** The icon of a group's heading (the board's NAV_ICON): a home, a folder, a circled mark, a bin and a gear. */
const GROUP_ICON: Record<string, ReactElement> = {
  home: (
    <>
      <path d="M3 9.5 10 3.5l7 6V17H3Z" />
      <path d="M8 17v-4.5h4V17" />
    </>
  ),
  folder: <path d="M2.5 5h5l1.5 2h8.5v9h-15Z" />,
  needs: (
    <>
      <circle cx="10" cy="10" r="7.5" />
      <path d="M10 6v4.5M10 13.5v.1" />
    </>
  ),
  bin: <path d="M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11" />,
  gear: (
    <>
      <circle cx="10" cy="10" r="2.6" />
      <path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6" />
    </>
  ),
};

function Nav({ view, overview, needs }: { view: MemoriesView; overview: MemoryOverview; needs: Needs }) {
  /** `need` counts are the ones that wait on the person: shown only above 0, in the need colour, and read as "waiting". Other counts stay quiet grey. */
  const link = (to: MemoriesView, label: string, count?: number, current = false, need = false) => (
    <a key={label} className="navbtn" href={hashOf(to)} aria-current={current ? "page" : undefined}>
      <span>{label}</span>
      {count !== undefined && (!need || count > 0) && (
        <span className={need ? "n mm-needn" : "n"}>
          {count}
          {need && <span className="vh"> waiting</span>}
        </span>
      )}
    </a>
  );
  const group = (name: string, icon: string, children: ReactNode) => (
    <div className="ngroup" role="group" aria-label={name}>
      <span className="gh">
        <svg className="gi" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          {GROUP_ICON[icon]}
        </svg>
        <span className="gt">{name}</span>
      </span>
      {children}
    </div>
  );
  const onProject = (id: number) => (view.view === "project" || view.view === "projectLog") && view.id === id;
  return (
    <nav className="nav" aria-label="My memories">
      <div className="navin">
        {group("My memories", "home", link({ view: "overview" }, "Overview", needs.total, view.view === "overview", true))}
        {group(
          "Projects",
          "folder",
          <>
            {overview.projects.map((p) => link({ view: "project", id: p.id }, p.name, p.personal + p.shared, onProject(p.id)))}
            {link({ view: "global" }, "Global", overview.global, view.view === "global")}
          </>,
        )}
        {group(
          "Needs you",
          "needs",
          <>
            {link(requestsTarget(overview), "Requests", needs.requests, view.view === "requests", true)}
            {link({ view: "inbox" }, "Inbox", needs.offers, view.view === "inbox", true)}
            {link({ view: "conflicts" }, "Conflicts", needs.conflicts, view.view === "conflicts", true)}
            {link({ view: "import" }, "Import", needs.imports, view.view === "import", true)}
            {link({ view: "paused" }, "Paused syncs", needs.paused, view.view === "paused", true)}
          </>,
        )}
        {group(
          "Upkeep",
          "bin",
          <>
            {link({ view: "trash" }, "Recently deleted", overview.trash, view.view === "trash")}
            {link({ view: "review" }, "Review", needs.review, view.view === "review", true)}
            {link({ view: "log" }, "My log", undefined, view.view === "log")}
          </>,
        )}
        {group(
          "Settings",
          "gear",
          <>
            {link({ view: "settingsMemories" }, "Memories", undefined, view.view === "settingsMemories")}
            {link({ view: "settingsTags" }, "Tags", undefined, view.view === "settingsTags")}
            {link({ view: "reviewer" }, "Reviewer", undefined, view.view === "reviewer")}
          </>,
        )}
      </div>
    </nav>
  );
}

/** Whether the brain is off on every one of the person's machines (the Overview is then an introduction); null until the switches are read, and false when they cannot be. */
function useBrainOff(api: Pick<BrainSwitchesApi, "access">, rev: number, active: boolean): boolean | null {
  const [off, setOff] = useState<boolean | null>(null);
  const load = useCallback(async () => {
    if (!active) return;
    try {
      setOff((await api.access()).reporters.every((r) => !r.on));
    } catch {
      setOff(false);
    }
  }, [api, active]);
  useLive(rev, load, String(active));
  return off;
}

/** Settings > Memories and Settings > Tags are drawn in the board; their pages come with #1689 (SPEC 13.8 "Not yet"). Until then each says so. */
function SettingsLater({ title, lead }: { title: string; lead: string }) {
  return (
    <>
      <PageHeader title={title} lead={lead} />
      <Panel>
        <div className="mm-pad mm-intro" data-testid="settings-later">
          <h2>This page is not built yet</h2>
          <p>It arrives with issue 1689. Until then, the brain&apos;s switches for each machine are in My reporters, in its Memories window.</p>
          <div className="row2">
            <a className="btn" href="#/me/reporters">
              Open My reporters
            </a>
          </div>
        </div>
      </Panel>
    </>
  );
}

function Body(props: Props & { view: MemoriesView; overview: MemoryOverview; needs: Needs; off: boolean | null; admin: boolean; meId: number | null; meName: string; refresh: () => Promise<void> }) {
  const { view, overview, api } = props;
  const requests = props.requests ?? requestsApi;
  const projects: ProjectInfo[] = overview.projects.map((p) => ({ id: p.id, name: p.name, maintainer: p.maintainer }));
  const go = (v: MemoriesView) => () => {
    window.location.hash = hashOf(v);
  };
  switch (view.view) {
    case "global":
      return <MemoryListPage key={`global${JSON.stringify(view.preset ?? {})}`} api={api} access={props.access} sync={props.sync ?? syncApi} target={{ global: true }} preset={view.preset} lastVisit={overview.lastVisit ?? null} admin={props.admin} rev={props.rev} accessRev={props.accessRev} now={props.now} indexing={overview.indexing === true} />;
    case "project": {
      const p = projects.find((x) => x.id === view.id);
      return p ? (
        <MemoryListPage key={`${p.id}${JSON.stringify(view.preset ?? {})}`} preset={view.preset} lastVisit={overview.lastVisit ?? null} api={api} requests={requests} review={props.review ?? reviewApi} sync={props.sync ?? syncApi} access={props.access} offers={props.offers ?? offersApi} target={{ global: false, project: p }} admin={props.admin} rev={props.rev} accessRev={props.accessRev} now={props.now} indexing={overview.indexing === true} onRenamed={() => void props.refresh()} />
      ) : (
        <NotYours go={go({ view: "overview" })} />
      );
    }
    case "requests":
      // An Admin who is not a member of the project is not in the person's own list, and reads after a confirmation; anyone else the project is not in is told so by the route.
      return (
        <RequestsPage
          key={view.id}
          api={requests}
          projectId={view.id}
          projectName={projects.find((x) => x.id === view.id)?.name ?? null}
          meName={props.meName}
          meId={props.meId}
          admin={props.admin}
          rev={props.rev}
          now={props.now}
          open={view.request}
          leave={projects.some((x) => x.id === view.id) ? go({ view: "project", id: view.id }) : () => (window.location.hash = "#/admin/projects")}
        />
      );
    case "projectLog": {
      const p = projects.find((x) => x.id === view.id);
      return p ? (
        <ProjectLogPage api={props.access} projectId={p.id} rev={props.accessRev} embedded back={{ href: hashOf({ view: "project", id: p.id }), label: p.name }} />
      ) : (
        <NotYours go={go({ view: "overview" })} />
      );
    }
    case "memory":
      return <MemoryPage key={view.id} api={api} requests={requests} offers={props.offers ?? offersApi} sync={props.sync ?? syncApi} id={view.id} me={props.meId} projects={projects} rev={props.rev} now={props.now} onGone={go({ view: "trash" })} />;
    case "trash":
      return <TrashPage api={api} rev={props.rev} now={props.now} projects={projects} />;
    case "import":
      return <ImportPage api={props.sync ?? syncApi} rev={props.rev} />;
    case "paused":
      return <PausedPage api={props.sync ?? syncApi} rev={props.rev} />;
    case "conflicts":
      return <ConflictsPage api={props.sync ?? syncApi} rev={props.rev} selected={view.id ?? null} />;
    case "review":
      return <ReviewPage api={props.review ?? reviewApi} rev={props.rev} now={props.now} projects={projects} selected={view.id ?? null} />;
    case "inbox":
      return <InboxPage api={props.offers ?? offersApi} rev={props.rev} now={props.now} selected={view.id ?? null} sent={view.sent === true} />;
    case "settingsMemories":
      return <SettingsLater title="Memories" lead="Which of your machines save and find memories, and what each may do." />;
    case "settingsTags":
      return <SettingsLater title="Tags" lead="The tags on your memories, and what they hold." />;
    case "reviewer":
      return <ReviewerSettingsPage api={props.review ?? reviewApi} rev={props.rev} />;
    case "log":
      return <MyLog api={api} rev={props.rev} meId={props.meId} />;
    default:
      return <Overview overview={overview} needs={props.needs} api={api} off={props.off} rev={props.rev} />;
  }
}

function NotYours({ go }: { go: () => void }) {
  return (
    <>
      <h1 className="vh">My memories</h1>
      <Blank title="Not one of your projects">
      You are not a member of this project, so its memories are not yours to read.{" "}
      <button type="button" className="btn sm" onClick={go}>
        Back to My memories
      </button>
      </Blank>
    </>
  );
}

function TrashPage({ api, rev, now, projects }: { api: MemoriesApi; rev: number; now: number; projects: ProjectInfo[] }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<{ total: number; page: number; pageSize: number; rows: MemoryListRow[] } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await api.trash(page, pageSize));
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, page, pageSize]);
  const reload = useLive(rev, load, `${page}|${pageSize}`);
  useEffect(() => {
    // A page that was the last and has emptied (a restore) shows the one before it.
    if (data && data.rows.length === 0 && data.total > 0 && page > 1) setPage(page - 1);
  }, [data, page]);
  const restore = async (m: MemoryListRow) => {
    setBusy(m.id);
    try {
      await api.restore(m.id);
      raiseRestored(m, projectName(m.projectId));
      await reload();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(null);
    }
  };
  const projectName = (id: number | null) => (id === null ? "Global" : (projects.find((p) => p.id === id)?.name ?? "A project"));
  return (
    <>
      <PageHeader title="Recently deleted" lead="Deleted memories stay here, with all their text, for 30 days. Your agents cannot see them. Open one to read it and see why it was deleted, then restore it or let it go." />
      {err && !data ? (
        <Panel>
          <div className="errbox" role="alert">
            {err}
          </div>
        </Panel>
      ) : !data ? (
        <Panel>
          <p className="hint mm-pad">Loading…</p>
        </Panel>
      ) : data.total === 0 ? (
        <Blank title="Nothing was deleted">When you, your agent, a review or an Admin deletes a memory, it waits here for 30 days.</Blank>
      ) : (
        <Panel>
          <div className="mm-tbox">
            {err && (
              <div className="errbox" role="alert">
                {err}
              </div>
            )}
            <div className="tw2">
              <table className="ptab mm-list mm-fixed" aria-label="Recently deleted" data-testid="trash-list">
                <colgroup>
                  <col />
                  <col className="mm-w190" />
                  <col className="mm-w190" />
                  <col className="mm-w130" />
                  <col className="mm-w190" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Memory</th>
                    <th scope="col">Deleted by</th>
                    <th scope="col">Why</th>
                    <th scope="col">Gone for good</th>
                    <th scope="col">
                      <span className="vh">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((m) => (
                    <tr key={m.id}>
                      <td className="name">
                        <div className="mm-cell">
                          <a className="mm-open mono" href={hashOf({ view: "memory", id: m.id })}>
                            {m.name}
                          </a>
                          <span className="mm-desc">{m.description}</span>
                        </div>
                      </td>
                      <td className="mm-c" data-l="Deleted by">
                        {deletedBy(m.trashedByKind, m.trashedByName)}
                      </td>
                      <td className="mm-c" data-l="Why">
                        {deletedWhy(m.trashedByKind, m.trashReason)}
                      </td>
                      <td className="mm-c" data-l="Gone for good">
                        {m.endsAt === undefined ? "" : dayOf(m.endsAt)}
                        {m.endsAt !== undefined && <span className="hint mm-dd">in {daysLeft(m.endsAt, now)}</span>}
                      </td>
                      <td className="n mm-c">
                        <span className="row2">
                          <a className="btn sm" href={hashOf({ view: "memory", id: m.id })} aria-label={`Open ${m.name}`}>
                            Open
                          </a>
                          <Tip bare text={restoreTip(projectName(m.projectId), m.trashedByKind, false)}>
                            {(tip) => (
                              <button type="button" className="btn sm" disabled={busy !== null} aria-describedby={tip} onClick={() => void restore(m)} aria-label={`Restore ${m.name}`}>
                                Restore
                              </button>
                            )}
                          </Tip>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(data.total > 25 || data.total > data.pageSize) && <Pager id="mm-trash-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
          </div>
        </Panel>
      )}
    </>
  );
}

function MyLog({ api, rev, meId }: { api: MemoriesApi; rev: number; meId: number | null }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<{ total: number; page: number; pageSize: number; entries: MemoryLogEntry[] } | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try {
      setData(await api.log(null, page, pageSize));
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, page, pageSize]);
  useLive(rev, load, `${page}|${pageSize}`);
  const who = (e: MemoryLogEntry): string => (e.agentName ? `${e.agentName}, an agent` : e.personId !== null && e.personId === meId ? "You, in the console" : "A person");
  const when = (t: number) => new Date(t).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  return (
    <>
      <PageHeader title="My log" lead="Everything done to your own memories, and the sessions of yours that were given memories. Who and when, never any text." />
      <Panel>
        {err && !data ? (
          <div className="errbox" role="alert">
            {err}
          </div>
        ) : !data ? (
          <p className="hint mm-pad">Loading…</p>
        ) : data.total === 0 ? (
          <div className="none">
            <b>Nothing has happened yet</b>
            <p className="hint">Each touch of one of your memories appears here.</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list" aria-label="My log" data-testid="my-log">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((e) => (
                    <tr key={e.seq}>
                      <td className="mm-c" data-l="When">
                        {when(e.t)}
                      </td>
                      <td className="mm-c" data-l="Who">
                        {who(e)}
                      </td>
                      <td className="name" data-l="What happened">
                        {ACT_WORDS[e.act] ?? e.act}
                        {e.memoryId ? (
                          <>
                            {" "}
                            <a className="mm-open" href={hashOf({ view: "memory", id: e.memoryId })}>
                              a memory
                            </a>
                          </>
                        ) : e.loadedCount != null ? (
                          ` ${plural(e.loadedCount, "memory", "memories")}`
                        ) : (
                          ""
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager id="mm-mylog-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
          </div>
        )}
      </Panel>
    </>
  );
}
