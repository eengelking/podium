// #/admin (issue #36): create and revoke the tokens people report with, arrange them in groups, and read the admin log.
// Opened with a name and a token: an Administrator's own, or the name Admin with the admin secret (#215). A browser already
// signed in to respond as an Administrator opens without typing them. The token is typed into a password field, sent once,
// and dropped; the session is an HttpOnly cookie this page cannot read. A newly made token is held in state only until the owner says it is saved.
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import "../fleet.css";
import "./admin.css";
import { StreamTopBar } from "../components/StreamTopBar";
import { PageBanner } from "../components/PageBanner";
import { PAGE_INFO } from "../pageInfo";
import { useTheme } from "../useTheme";
import { useShortcuts } from "../useShortcuts";
import type { UseFleetOptions } from "../useFleet";
import type { GroupNoticesApi, PeersApi, RespondApi } from "../respondApi";
import { useHeartbeat } from "../useHeartbeat";
import { usePageVisible } from "../usePageVisible";
import { SignedInPerson, useAnotherPerson } from "../signInTurn";
import { APP_NAME } from "../types";
import { AdminError, makeApi } from "./adminApi";
import { CertificatesTab } from "./CertificatesTab";
import { GroupsTab, type GroupPaging } from "./GroupsTab";
import { ARCHIVED_LEAD, ArchivedChannelsTab, type ArchivedPaging } from "./ArchivedChannelsTab";
import { MemoryRecordTab, RECORD_LEAD } from "./MemoryRecordTab";
import { MemorySettingsTab, SETTINGS_LEAD } from "./MemorySettingsTab";
import { PEOPLE_MEMORIES_LEAD, PeopleMemoriesTab } from "./PeopleMemories";
import { ProjectsTab, type ProjectPaging } from "./ProjectsTab";
import { PROJECTS_LEAD } from "./projectsApi";
import { LogTab } from "./LogTab";
import { ModelPricesTab } from "./ModelPricesTab";
import { AdminFoot, PageHeader } from "./Page";
import { PeopleTab, type PeoplePaging } from "./PeopleTab";
import { OnceBox, type Created } from "./OnceBox";
import { ReportersTab, type ReporterPaging } from "./ReportersTab";
import { DataPage } from "./DataPage";
import { REPORT_CONFIGS, ReportPage, SPEND_CONFIG } from "./ReportPages";
import { SessionsPage, UsagePage } from "./TimePages";
import { HarnessPage } from "./HarnessPage";
import { PeoplePage } from "./ReportingExtras";
import { ToolsPage } from "./ToolsPage";
import { ReportingTab } from "./ReportingTab";
import { makeReportsClient } from "./reportsApi";
import { SettingsTab } from "./SettingsTab";
import { SpendPage } from "./SpendPage";
import { StoredActivityTab } from "./StoredActivityTab";
import { AboutTab } from "./AboutTab";
import { Console } from "../Console";
import { NoticeDock, StatusLine } from "../components/NoticeDock";
import { dropNotice } from "../components/noticeStore";
import { STOPPED_NOTICE_ID } from "./ReporterRequests";
import { dropDone } from "./ToldRead";
import { WithoutRespond } from "../useRespond";

/** Why Admin locked, when the server ended the session because another person signed in to the console (#1547). */
const ENDED_BY_ANOTHER = "Someone else signed in to the console, so Admin is locked. Sign in with your name and token to continue.";

/** What GET /session says of this page's session. `ended` is there only on a locked one that another sign-in ended. */
interface SessionNow {
  unlocked: boolean;
  personId?: number | null;
  ended?: "another-sign-in";
}

type Status = "checking" | "locked" | "open" | "disabled";
type TabId = "people" | "groups" | "archived" | "reporters" | "reporting" | "settings" | "certs" | "prices" | "spend" | "log" | "usage" | "rpeople" | "sessions" | "failures" | "tools" | "harness" | "activity" | "kept" | "stored" | "about" | "projects" | "record" | "pmem" | "mset";
const PAGES: Record<TabId, { name: string; lead: string }> = {
  people: { name: "People", lead: "Each person gets a token that only works with their own name. A report is accepted when the two match." },
  groups: { name: "Groups", lead: "Arrange people into groups. The fleet wall shows a band per group." },
  archived: { name: "Archived channels", lead: ARCHIVED_LEAD },
  reporters: { name: "Reporters", lead: "Every reporter this server has heard from, and whether it is still reporting." },
  reporting: { name: "Security", lead: "What proves who a reporter is, and what protects the tokens and certificates." },
  settings: { name: "Settings", lead: "Server-wide choices. A change applies to everyone on this server." },
  certs: { name: "Certificates", lead: "Podium's own certificate authority (CA) and the certificates it signs. Reporters trust the CA and connect on the reporter port, which accepts only a valid reporter certificate. The console is served over HTTP; put a proxy in front of it for HTTPS." },
  prices: { name: "Model prices", lead: "What Podium charges each model per million tokens, in dollars. It uses these to work out what a session cost." },
  spend: { name: SPEND_CONFIG.title, lead: SPEND_CONFIG.lead },
  log: { name: "Admin log", lead: "What happened in Admin, newest first." },
  usage: { name: REPORT_CONFIGS.usage.title, lead: REPORT_CONFIGS.usage.lead },
  rpeople: { name: REPORT_CONFIGS.people.title, lead: REPORT_CONFIGS.people.lead },
  sessions: { name: REPORT_CONFIGS.sessions.title, lead: REPORT_CONFIGS.sessions.lead },
  failures: { name: REPORT_CONFIGS.failures.title, lead: REPORT_CONFIGS.failures.lead },
  tools: { name: REPORT_CONFIGS.tools.title, lead: REPORT_CONFIGS.tools.lead },
  harness: { name: REPORT_CONFIGS.harness.title, lead: REPORT_CONFIGS.harness.lead },
  activity: { name: REPORT_CONFIGS.activity.title, lead: REPORT_CONFIGS.activity.lead },
  kept: { name: "Data", lead: "What Podium stores, for how long, and what you can remove. Reports read this, never the live stream alone." },
  stored: { name: "Stored activity", lead: "The Activity history Podium has kept, by session. Delete what you no longer need, in bulk." },
  about: { name: "About", lead: "What software this server and its reporters are running." },
  projects: { name: "Memory projects", lead: PROJECTS_LEAD },
  record: { name: "Memory record", lead: RECORD_LEAD },
  pmem: { name: "People's memories", lead: PEOPLE_MEMORIES_LEAD },
  mset: { name: "Memory settings", lead: SETTINGS_LEAD },
};
/** The side menu: pages in groups, in the order they are listed. */
const NAV: { name: string; icon: GroupIconName; ids: TabId[] }[] = [
  { name: "People and access", icon: "access", ids: ["people", "groups", "archived", "reporters"] },
  { name: "Server", icon: "server", ids: ["settings", "prices", "reporting", "certs", "kept", "stored", "about"] },
  { name: "Reporting", icon: "reporting", ids: ["usage", "spend", "rpeople", "sessions", "tools", "harness", "failures", "activity"] },
  // The Memories group sits before Activity, as the accepted mockup has it (mockup/podium-admin-memories.html): the projects (#1396), the people's memories (#1403), the record and the settings.
  { name: "Memories", icon: "memories", ids: ["projects", "pmem", "record", "mset"] },
  { name: "Activity", icon: "activity", ids: ["log"] },
];
/** Reporting pages draw their own header, which carries Export (#484). */
const REPORT_TABS: ReadonlySet<TabId> = new Set(["usage", "spend", "rpeople", "sessions", "tools", "harness", "failures", "activity"]);
/** Pages that draw their own header, because it carries an action: the reports' Export (#484) and About's Copy details (#862). */
const OWN_HEADER: ReadonlySet<TabId> = new Set([...REPORT_TABS, "about", "projects", "pmem"]);

type GroupIconName = "access" | "server" | "reporting" | "activity" | "memories";
/** Outline glyphs that lead a menu group's heading; on the narrow strip they stand in for the heading. */
const GROUP_ICON: Record<GroupIconName, ReactNode> = {
  access: (
    <>
      <circle cx="6" cy="5.5" r="2.5" />
      <path d="M1.5 13.5c.4-2.4 2.2-3.8 4.5-3.8s4.1 1.4 4.5 3.8" />
      <path d="M11 3.4a2.4 2.4 0 0 1 0 4.4M12.6 10c1.2.5 1.9 1.6 2.1 3.2" />
    </>
  ),
  server: (
    <>
      <rect x="2" y="2.5" width="12" height="4.5" rx="1" />
      <rect x="2" y="9" width="12" height="4.5" rx="1" />
      <path d="M4.5 4.75h.01M4.5 11.25h.01" />
    </>
  ),
  memories: (
    <>
      <path d="M3 3.5h7a3 3 0 0 1 3 3v6H6a3 3 0 0 1-3-3z" />
      <path d="M5.5 6.5h5M5.5 9h3" />
    </>
  ),
  reporting: <path d="M3 13V8M7 13V4M11 13V6M2 13.5h12" />,
  activity: <path d="M1.5 8h3l2-5 3 10 2-5h3" />,
};

/** The pages a link elsewhere in the console can open: `#/admin/settings`, `#/admin/certificates`, `#/admin/harness` and `#/admin/archived-channels` (a request to delete one for good, #1496). */
function tabForHash(hash: string): TabId | null {
  return hash === "#/admin/settings" ? "settings" : hash === "#/admin/certificates" ? "certs" : hash === "#/admin/harness" ? "harness" : hash === "#/admin/archived-channels" ? "archived" : hash === "#/admin/projects" ? "projects" : null;
}

interface AdminViewProps {
  base?: string;
  fleetOptions?: UseFleetOptions;
  respondApi?: RespondApi;
  peersApi?: PeersApi;
  groupNoticesApi?: GroupNoticesApi;
}

export function AdminView(props: AdminViewProps) {
  return (
    <Console fleetOptions={props.fleetOptions} respondApi={props.respondApi} groupNoticesApi={props.groupNoticesApi}>
      <AdminPageView {...props} />
    </Console>
  );
}

function AdminPageView({ base = "/api/admin", fleetOptions, peersApi }: AdminViewProps) {
  const theme = useTheme();
  // Admin has no single-key shortcuts yet, but the drawer shows and saves the one setting every page shares (#1129).
  const [shortcuts, setShortcuts] = useShortcuts();
  // The reporters pill's dot pulses on the fleet page's shared beat, which this root carries as data-beat.
  const root = useRef<HTMLDivElement>(null);
  const visible = usePageVisible();
  useHeartbeat(root, visible);
  const api = useMemo(() => makeApi(base), [base]);
  const client = useMemo(() => makeReportsClient(base, api), [base, api]);
  const [status, setStatus] = useState<Status>("checking");
  // The lock form is gone once Admin opens, so focus goes to the page's heading and not to the top of the document (#636).
  const focusPage = useRef(false);
  // It looks again on each render until the heading is there, since the page may draw it a moment after it opens.
  useEffect(() => {
    if (status !== "open" || !focusPage.current) return;
    const h = document.querySelector<HTMLElement>(".adminv h1");
    if (h) {
      focusPage.current = false;
      h.tabIndex = -1;
      h.focus();
    }
  });
  const [notice, setNotice] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [build, setBuild] = useState<string | null>(null);
  const [nightly, setNightly] = useState<string | null>(null);
  const [tab, setTab] = useState<TabId>(() => tabForHash(window.location.hash) ?? "people");
  const [created, setCreated] = useState<Created | null>(null);
  const [counts, setCounts] = useState<Partial<Record<TabId, number>>>({});
  const [paging, setPaging] = useState({
    people: { page: 1, pageSize: 50, q: "", sort: "name", dir: "asc" } as PeoplePaging,
    groups: { page: 1, pageSize: 50, sort: "name", dir: "asc" } as GroupPaging,
    archived: { page: 1, pageSize: 25, q: "", sort: "at", dir: "desc" } as ArchivedPaging,
    projects: { page: 1, pageSize: 50, sort: "name", dir: "asc" } as ProjectPaging,
    reporters: { page: 1, pageSize: 50, q: "", state: "", sort: "last", dir: -1 } as ReporterPaging,
    log: { page: 1, pageSize: 50 },
  });

  // The token shown once goes when another person signs in to the console (#1547). A sign-out alone keeps it: replacing your own token ends your own sign-in.
  const anotherAtConsole = useAnotherPerson(created !== null);
  useEffect(() => {
    if (anotherAtConsole) setCreated(null);
  }, [anotherAtConsole]);

  // The title names the section once Admin is open (#636); the lock screen has no section, so it stays "Podium admin".
  const sectionName = status === "open" ? PAGES[tab].name : null;
  useEffect(() => {
    document.title = sectionName ? `${sectionName} - ${APP_NAME} admin` : `${APP_NAME} admin`;
  }, [sectionName]);
  // Following #/admin/settings (the link in the wall's confirmation) or #/admin/certificates (the header's certificate pill)
  // while Admin is already open switches the tab.
  useEffect(() => {
    const onHash = () => {
      const t = tabForHash(window.location.hash);
      if (t) setTab(t);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  // Choosing a tab from the menu drops an Admin hash, so following the same link again (the header pill) is a change the page sees.
  const pickTab = useCallback((id: TabId) => {
    if (tabForHash(window.location.hash)) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setTab(id);
  }, []);
  // A browser signed in to respond as an Administrator opens Admin with no second sign-in (#215).
  const openFromRespond = useCallback(
    () =>
      api("POST", "/unlock/from-respond").then(
        () => true,
        () => false,
      ),
    [api],
  );
  useEffect(() => {
    let live = true;
    api<{ enabled: boolean; unlocked: boolean; version?: string; build?: string | null; nightly?: string | null }>("GET", "/session")
      .then(async (s) => {
        if (!live) return;
        setVersion(s.version ?? null);
        setBuild(s.build ?? null);
        setNightly(s.nightly ?? null);
        if (s.enabled && !s.unlocked && (await openFromRespond())) return live && setStatus("open");
        // Admin locked while its page was not open: what the earlier unlock raised goes too (#1547).
        if (live && !s.unlocked) (dropNotice(STOPPED_NOTICE_ID), dropDone());
        if (live) setStatus(!s.enabled ? "disabled" : s.unlocked ? "open" : "locked");
      })
      .catch(() => live && (setNotice("Could not reach the server."), setStatus("locked")));
    return () => {
      live = false;
    };
  }, [api, openFromRespond]);

  // Whether the words of someone's request are on screen (#1389): a lock drops them, and the lock screen says the read ended.
  const wordsOpen = useRef(false);
  const onWords = useCallback((open: boolean) => {
    wordsOpen.current = open;
  }, []);
  const wordsDropped = useRef(false);
  // Set from the lock until Admin is open again: a page that reads two things at once is refused twice, and the second must not undo what the first said.
  const shut = useRef(false);
  // Back to the lock screen: forget any token still on screen.
  const lockedOut = useCallback((why = "Admin locked after 10 minutes without activity. Sign in with your name and token to continue.") => {
    setCreated(null);
    setNotice(wordsDropped.current ? `${why} The words you were reading were cleared, and the read has ended.` : why);
    wordsDropped.current = false;
    dropNotice(STOPPED_NOTICE_ID);
    dropDone();
    setStatus("locked");
  }, []);
  // Another person signing in to the console ends this session on the server (#1547): the page stops at the lock screen, and does not reopen as the newcomer.
  const endedByAnother = useCallback(() => {
    shut.current = true;
    lockedOut(ENDED_BY_ANOTHER);
  }, [lockedOut]);
  // Another Administrator can also open Admin in this browser, from another tab, and this page would go on under their session. Both are looked for when the page
  // opens, when the console's person changes and each time the tab is shown, without counting as activity; what was on screen for the one before then goes.
  const atConsole = useContext(SignedInPerson);
  const holder = useRef<number | null | undefined>(undefined);
  const [hands, setHands] = useState(0);
  useEffect(() => {
    if (status !== "open") {
      holder.current = undefined;
      return;
    }
    if (!visible) return;
    let live = true;
    api<SessionNow>("GET", "/session", undefined, { background: true })
      .then((s) => {
        if (!live) return;
        if (s.ended) return endedByAnother();
        if (!s.unlocked || s.personId === undefined) return;
        if (holder.current !== undefined && holder.current !== s.personId) {
          setCreated(null);
          dropNotice(STOPPED_NOTICE_ID);
          dropDone();
          setHands((n) => n + 1);
        }
        holder.current = s.personId;
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api, status, visible, atConsole, endedByAnother]);
  // An Admin who takes themselves out of Administrators goes straight to the sign-in: their session is over (#1390).
  const onRemovedSelf = useCallback(() => {
    shut.current = true;
    lockedOut("You are no longer in Administrators, so Admin is locked.");
  }, [lockedOut]);
  // The idle lock: an Administrator still signed in to respond is let back in; anyone else gets the sign-in.
  const onLocked = useCallback(() => {
    if (shut.current) return;
    shut.current = true;
    // Noted before the page is taken down, which forgets it.
    if (wordsOpen.current) wordsDropped.current = true;
    setCreated(null);
    setStatus("checking");
    // A session another sign-in ended is not reopened from that sign-in. When the server cannot say, the idle lock's way is taken.
    void api<SessionNow>("GET", "/session", undefined, { background: true })
      .catch(() => null)
      .then(async (s) => {
        if (s?.ended) return endedByAnother();
        if (!(await openFromRespond())) return lockedOut();
        wordsDropped.current = false;
        shut.current = false;
        setStatus("open");
      });
  }, [api, endedByAnother, lockedOut, openFromRespond]);
  const lockNow = () => {
    shut.current = true;
    wordsDropped.current = wordsOpen.current;
    void api("POST", "/lock").catch(() => undefined);
    lockedOut("Admin is locked.");
  };

  const setCount = (id: TabId) => (n: number) => setCounts((c) => (c[id] === n ? c : { ...c, [id]: n }));
  const onCountPeople = useMemo(() => setCount("people"), []);
  const onCountGroups = useMemo(() => setCount("groups"), []);
  const onCountArchived = useMemo(() => setCount("archived"), []);
  const onCountReporters = useMemo(() => setCount("reporters"), []);
  const onCountProjects = useMemo(() => setCount("projects"), []);
  const onCountRecord = useMemo(() => setCount("record"), []);
  const onProjectPaging = useCallback((p: Partial<ProjectPaging>) => setPaging((s) => ({ ...s, projects: { ...s.projects, ...p } })), []);
  const onCountSpend = useMemo(() => setCount("spend"), []);
  const onCountLog = useMemo(() => setCount("log"), []);
  const onCountStored = useMemo(() => setCount("stored"), []);
  const onPeoplePaging = useCallback((p: Partial<PeoplePaging>) => setPaging((s) => ({ ...s, people: { ...s.people, ...p } })), []);
  const onGroupPaging = useCallback((p: Partial<GroupPaging>) => setPaging((s) => ({ ...s, groups: { ...s.groups, ...p } })), []);
  const onArchivedPaging = useCallback((p: Partial<ArchivedPaging>) => setPaging((s) => ({ ...s, archived: { ...s.archived, ...p } })), []);
  const onReportersPaging = useCallback((p: Partial<ReporterPaging>) => setPaging((s) => ({ ...s, reporters: { ...s.reporters, ...p } })), []);
  const onLogPaging = useCallback((p: { page?: number; pageSize?: number }) => setPaging((s) => ({ ...s, log: { ...s.log, ...p } })), []);

  const page = PAGES[tab];
  const pageRef = useRef<HTMLDivElement>(null);
  // The page scrolls on its own, so a new page would otherwise open at the old page's scroll position.
  useEffect(() => {
    pageRef.current?.scrollTo?.(0, 0);
  }, [tab]);
  return (
    <div ref={root} className="podium">
      <div className="app" style={{ gridTemplateRows: "auto auto 1fr" }}>
        <StreamTopBar page={PAGE_INFO.admin.name} fleetOptions={fleetOptions} peersApi={peersApi} />
        <PageBanner name={PAGE_INFO.admin.name} description={PAGE_INFO.admin.description} wall={{ theme, shortcuts, onShortcuts: setShortcuts }} />
        <StatusLine />
        <WithoutRespond>
        <main className="adminv" aria-label="Admin">
          {status === "checking" && (
            <div className="solo">
              <div className="solo-in empty">Checking…</div>
              <AdminFoot version={version} build={build} nightly={nightly} />
            </div>
          )}
          {status === "disabled" && (
            <div className="solo">
              <div className="solo-in">
                <div className="lock">
                  <h1>Admin is off</h1>
                  <p className="lead">This server is running without a token, so there is nothing to protect Admin with. Run podiumctl config unset PODIUM_TOKEN and podiumctl restart (the first start makes one), then reload.</p>
                </div>
              </div>
              <AdminFoot version={version} build={build} nightly={nightly} />
            </div>
          )}
          {status === "locked" && (
            <div className="solo">
              <div className="solo-in">
                <LockForm api={api} notice={notice} onUnlocked={() => ((shut.current = false), setNotice(""), (focusPage.current = true), setStatus("open"))} />
              </div>
              <AdminFoot version={version} build={build} nightly={nightly} />
            </div>
          )}
          {status === "open" && (
            <div className="shell" key={hands}>
              <nav className="nav" aria-label="Admin sections">
                <div className="navin">
                  {NAV.map((g) => (
                    <div key={g.name} className="ngroup" role="group" aria-label={g.name}>
                      <span className="gh" aria-hidden="true">
                        <svg className="gi" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
                          {GROUP_ICON[g.icon]}
                        </svg>
                        <span className="gt">{g.name}</span>
                      </span>
                      {g.ids.map((id) => (
                        <button key={id} type="button" className="navbtn" aria-current={tab === id ? "page" : undefined} onClick={() => pickTab(id)}>
                          {PAGES[id].name}
                          {counts[id] !== undefined && <span className="n">{counts[id]}</span>}
                        </button>
                      ))}
                    </div>
                  ))}
                  <div className="navfoot">
                    <button type="button" className="btn" onClick={lockNow}>
                      Lock Admin
                    </button>
                    <span className="hint">Locks after 10 minutes without activity.</span>
                  </div>
                </div>
                <AdminFoot version={version} build={build} nightly={nightly} />
              </nav>
              <div className="apage" ref={pageRef}>
                <div className="apage-in">
                  {created && !anotherAtConsole && <OnceBox c={created} onDone={() => setCreated(null)} />}
                  {!OWN_HEADER.has(tab) && <PageHeader title={page.name} lead={page.lead} />}
                  {tab === "people" && <PeopleTab api={api} base={base} {...paging.people} onPaging={onPeoplePaging} onCreated={setCreated} onCount={onCountPeople} onLocked={onLocked} onRemovedSelf={onRemovedSelf} />}
                  {tab === "groups" && <GroupsTab api={api} {...paging.groups} onPaging={onGroupPaging} onCount={onCountGroups} onLocked={onLocked} onRemovedSelf={onRemovedSelf} />}
                  {tab === "archived" && <ArchivedChannelsTab api={api} {...paging.archived} onPaging={onArchivedPaging} onCount={onCountArchived} onLocked={onLocked} />}
                  {tab === "pmem" && <PeopleMemoriesTab api={api} onLocked={onLocked} />}
                  {tab === "mset" && <MemorySettingsTab api={api} onLocked={onLocked} />}
                  {tab === "record" && <MemoryRecordTab api={api} onCount={onCountRecord} onLocked={onLocked} />}
                  {tab === "projects" && <ProjectsTab api={api} {...paging.projects} onPaging={onProjectPaging} onCount={onCountProjects} onLocked={onLocked} />}
                  {tab === "reporters" && <ReportersTab api={api} paging={paging.reporters} onPaging={onReportersPaging} onCount={onCountReporters} onLocked={onLocked} onWords={onWords} fleetOptions={fleetOptions} />}
                  {tab === "reporting" && <ReportingTab />}
                  {tab === "settings" && <SettingsTab api={api} onLocked={onLocked} />}
                  {tab === "certs" && <CertificatesTab api={api} onLocked={onLocked} />}
                  {tab === "prices" && <ModelPricesTab api={api} onLocked={onLocked} />}
                  {tab === "spend" && <SpendPage client={client} fleetOptions={fleetOptions} onCount={onCountSpend} onLocked={onLocked} />}
                  {tab === "usage" && <UsagePage cfg={REPORT_CONFIGS.usage} client={client} onLocked={onLocked} />}
                  {tab === "rpeople" && <PeoplePage cfg={REPORT_CONFIGS.people} client={client} onLocked={onLocked} />}
                  {tab === "sessions" && <SessionsPage cfg={REPORT_CONFIGS.sessions} client={client} onLocked={onLocked} />}
                  {tab === "failures" && <ReportPage cfg={REPORT_CONFIGS.failures} client={client} onLocked={onLocked} />}
                  {tab === "tools" && <ToolsPage cfg={REPORT_CONFIGS.tools} client={client} onLocked={onLocked} />}
                  {tab === "harness" && <HarnessPage cfg={REPORT_CONFIGS.harness} client={client} onLocked={onLocked} />}
                  {tab === "activity" && <ReportPage cfg={REPORT_CONFIGS.activity} client={client} onLocked={onLocked} />}
                  {tab === "kept" && <DataPage api={api} onLocked={onLocked} onGo={setTab} onCountStored={onCountStored} />}
                  {tab === "stored" && <StoredActivityTab api={api} onGo={setTab} onCount={onCountStored} onLocked={onLocked} />}
                  {tab === "about" && <AboutTab api={api} onLocked={onLocked} />}
                  {tab === "log" && <LogTab api={api} {...paging.log} onPaging={onLogPaging} onCount={onCountLog} onLocked={onLocked} />}
                </div>
                <AdminFoot version={version} build={build} nightly={nightly} className="afoot-narrow" />
              </div>
            </div>
          )}
        </main>
        </WithoutRespond>
        <NoticeDock />
      </div>
    </div>
  );
}

function LockForm({ api, notice, onUnlocked }: { api: ReturnType<typeof makeApi>; notice: string; onUnlocked: () => void }) {
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameField.current?.focus();
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !token) return setErr("Enter your name and your token.");
    setBusy(true);
    setErr("");
    try {
      await api("POST", "/unlock", { name: name.trim(), token });
      setToken("");
      onUnlocked();
    } catch (e2) {
      setToken("");
      if (e2 instanceof AdminError && e2.status === 429) {
        setErr(`Too many wrong tries. Try again in ${Math.max(1, Math.ceil((e2.retryAfterSec ?? 900) / 60))} minutes.`);
      } else if (e2 instanceof AdminError && e2.status === 401) {
        setErr("That name and token do not open Admin.");
      } else {
        setErr(e2 instanceof Error ? e2.message : "Could not unlock.");
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="lock" onSubmit={submit}>
      <div>
        <h1>Admin</h1>
        <p className="lead">Create and revoke the tokens people use to report to this Podium. Sign in with your name and token to continue. If you are signed in to respond as an Administrator, Admin opens without this, unless you locked it with Lock Admin.</p>
      </div>
      {notice && (
        <div className="hint ink2" role="status">
          {notice}
        </div>
      )}
      <label htmlFor="admin-name">Name</label>
      <input className="field" id="admin-name" type="text" autoComplete="username" ref={nameField} value={name} onChange={(e) => setName(e.target.value)} aria-describedby="admin-secret-hint" />
      <label htmlFor="admin-secret">Token</label>
      <input className="field mono" id="admin-secret" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)} aria-describedby="admin-secret-hint" />
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      <div className="row2">
        <button type="submit" className="btn pri" disabled={busy}>
          Unlock Admin
        </button>
      </div>
      <div className="hint" id="admin-secret-hint">
        Use your own name and token if you are in Administrators, or the name <span className="mono">Admin</span> with the admin secret. On the server’s machine, <span className="mono">podiumctl token</span> prints the secret. Admin locks again after 10 minutes without activity. After 5 wrong tries, a secret or token alike, it locks for 15 minutes.
      </div>
    </form>
  );
}
