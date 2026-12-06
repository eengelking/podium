// The Podium fleet console: top bar, the orchestrator rail, the wall or one orchestrator's page, and
// the activity / agent panel. Data comes from useFleet; everything here is presentation state.
import { SessionReadsProvider } from "./sessionReads";
import { RequestReadsProvider } from "./requestReads";
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./fleet.css";
import { mixedHarnesses } from "./harness";
import { idleOnBackground } from "./waiting";
import { filterSessions, defaultAgentDir, sortSessions, splitDetached, type AgentSortKey, type SortKey, type StatusFilter } from "./logic";
import { PAGE } from "./components/ActivityList";
import type { AgentSort } from "./components/AgentTree";
import { FocusView } from "./components/FocusView";
import { PageBanner } from "./components/PageBanner";
import { ChatRules } from "./components/ChatRules";
import { PAGE_INFO, myReportersDescription, type PageKey } from "./pageInfo";
import { Rail, type Split } from "./components/Rail";
import { ResizeHandle } from "./components/ResizeHandle";
import { SidePanel } from "./components/SidePanel";
import { TopBar } from "./components/TopBar";
import { PaneEdgeTab } from "./components/EdgeTab";
import { TopBarTab } from "./components/TopBarTab";
import { Legend } from "./components/Legend";
import { Wall } from "./components/Wall";
import { Board } from "./components/Board";
import { NoticeCorner, useCornerNotices } from "./components/NoticeCorner";
import { GroupNotices } from "./GroupNotices";
import { CONCLUDED_PREFIX, closedNotice, UPDATE_NOTICE_ID, type NoticeItem } from "./components/wallNotices";
import { useConcluded } from "./useConcluded";
import { closeNotice, closeUpdateNotice, removeSession, setShowBackgroundSessions, useFleet, type UseFleetOptions } from "./useFleet";
import { useDayNow, useNow } from "./useNow";
import { useHeldState } from "./useHeldState";
import { isUrgentChange, useUpdateEvery } from "./updateInterval";
import { useResizable } from "./useResizable";
import { useTheme } from "./useTheme";
import { useShortcuts } from "./useShortcuts";
import { useHotkeys } from "./useHotkeys";
import { useIdle } from "./useIdle";
import { usePageVisible } from "./usePageVisible";
import { useHeartbeat } from "./useHeartbeat";
import { usePanes } from "./usePanes";
import { usePeoplePrefs } from "./usePeoplePrefs";
import { usePins } from "./usePins";
import { ADMIN, buildUnits, filterByPeople, machineLabels, meFilter, NO_FILTER, orderUnits, peopleActive, type GroupBy, type MeRef, type PeopleFilter, type Unit } from "./people";
import type { WallPeople } from "./components/Wall";
import type { RailPeople } from "./components/Rail";
import { APP_NAME, type ActivityView } from "./types";
import { reportersLive, type FleetState } from "./store";
import { RespondProvider, useRespond } from "./useRespond";
import { ReplayReadsProvider } from "./replayReads";
import { brainApi, brainSwitchesApi, credentialsApi, groupNoticesApi, peersApi, type BrainApi, type BrainSwitchesApi, type CredentialsApi, type GroupNoticesApi, type PeersApi, type RespondApi } from "./respondApi";
import { useRefusedReporters } from "./useRefusedReporters";
import { useMyPeers } from "./useMyPeers";
import { MyReportersPage } from "./MyReporters";
import { MyUsagePage } from "./MyUsage";
import type { ReportsClient } from "./admin/reportsApi";
import { LazyBoundary } from "../LazyBoundary";
import { chatWith, fleetHash, openIn, replayIn } from "../route";
import { TrafficPage } from "./Traffic";
import { trafficApi, type TrafficApi } from "./trafficData";
import { ChatPage } from "./Chat";
import { chatApi, type ChatApi } from "./chatData";
import { RespondModal } from "./components/Respond";
import { ActivityOutputFlag } from "./components/BashRow";
import { BackgroundOutputFlag } from "./components/BackgroundList";
import type { SessionView } from "./types";
import { useStoppedFeatures } from "./stoppedFeatures";
import { labelOf } from "./versionLabel";

// The replay page is a separate script, fetched the first time a recording is opened (#754): most viewers never open one.
const ReplayPage = lazy(() => import("./components/ReplayPage").then((m) => ({ default: m.ReplayPage })));

const ENTER_MS = 1000;

/** The Respond modal (#206), for whichever live session it was opened on; it closes by itself if that session leaves. */
function RespondHost(props: { sessions: Record<string, SessionView>; now: number; adminFeedOn: boolean }) {
  const ctx = useRespond();
  const s = ctx?.openFor ? props.sessions[ctx.openFor] : undefined;
  useEffect(() => {
    if (ctx?.openFor && !s) ctx.close();
  }, [ctx, s]);
  return s ? <RespondModal s={s} now={props.now} adminFeedOn={props.adminFeedOn} /> : null;
}

/** Marks ids that appeared after the first render, for one second, so they play the enter animation. */
function useEntering(ids: readonly string[], ready: boolean): (id: string) => boolean {
  const first = useRef(new Map<string, number>());
  const primed = useRef(false);
  const now = Date.now();
  if (ready) {
    for (const id of ids) if (!first.current.has(id)) first.current.set(id, primed.current ? now : 0);
    primed.current = true;
  }
  return (id: string) => {
    const t = first.current.get(id);
    return !!t && now - t < ENTER_MS;
  };
}

export interface FleetAppProps {
  /** The kanban board (#346) instead of the wall; the rest of the console is the same. */
  board?: boolean;
  /** My reporters (#415) in the middle of the console instead of the wall, with the rail and the Activity panel collapsed at first (#446). */
  myReporters?: boolean;
  /** My usage (#726) in the middle of the console instead of the wall, with the rail and the Activity panel collapsed at first, as My reporters has them. */
  myUsage?: boolean;
  /** Traffic (#417) under the console's top bar, with no rail, wall or Activity panel. */
  traffic?: boolean;
  /** Chat (#1034) in the middle of the console instead of the wall, with the rail and the Activity panel collapsed at first, as the Board has them. It replaces Traffic. */
  chat?: boolean;
  /** For tests: drive the app from a given state instead of the server. */
  state?: FleetState;
  fleetOptions?: UseFleetOptions;
}

function LiveFleetApp({ fleetOptions, board, myReporters, myUsage, traffic, chat }: { fleetOptions?: UseFleetOptions; board?: boolean; myReporters?: boolean; myUsage?: boolean; traffic?: boolean; chat?: boolean }) {
  const live = useFleet(fleetOptions);
  const [every, change] = useUpdateEvery();
  // The page below redraws once per chosen interval (#138); a session needing the viewer or a failure shows at once.
  const state = useHeldState(live, every * 1000, isUrgentChange);
  return <FleetView state={state} updateEvery={every} onUpdateEvery={change} board={board} myReporters={myReporters} myUsage={myUsage} traffic={traffic} chat={chat} />;
}

export function FleetApp(props: FleetAppProps = {}) {
  if (props.state) return <FleetView state={props.state} board={props.board} myReporters={props.myReporters} myUsage={props.myUsage} traffic={props.traffic} chat={props.chat} />;
  return <LiveFleetApp fleetOptions={props.fleetOptions} board={props.board} myReporters={props.myReporters} myUsage={props.myUsage} traffic={props.traffic} chat={props.chat} />;
}

interface FleetViewProps {
  state: FleetState;
  /** Show the kanban board in the middle instead of the wall or an orchestrator's page (#346). */
  board?: boolean;
  /** Seconds between redraws; the clock moves on the same interval. */
  updateEvery?: number;
  onUpdateEvery?: (seconds: number) => void;
  /** For tests: the respond API, so the sign-in the wall reads "me" from can be faked. */
  respondApi?: RespondApi;
  /** Show My reporters (#415) in the middle instead of the wall or an orchestrator's page, between the rail and the Activity panel (#446). */
  myReporters?: boolean;
  /** Show My usage (#726) in the middle instead of the wall or an orchestrator's page, between the rail and the Activity panel. */
  myUsage?: boolean;
  /** For tests: My reporters' API. */
  peersApi?: PeersApi;
  /** The directory rules on My reporters (#1396). A test that gives its own `peersApi` leaves them off unless it gives this too. */
  brainApi?: BrainApi;
  /** The brain's switches on My reporters (#1395). A test that gives its own `peersApi` leaves them off unless it gives this too. */
  brainSwitchesApi?: BrainSwitchesApi;
  /** The notices and the history of replaced credentials on My reporters (#1434). A test that gives the page its own peers API gets none unless it passes this. */
  credentialsApi?: CredentialsApi;
  /** The notices of changes to a group's channel, in the lower-right corner on any page (#1488). */
  groupNoticesApi?: GroupNoticesApi;
  /** For tests: My usage's reports. */
  usageClient?: ReportsClient;
  /** Show Traffic (#417) under the top bar instead of the rail, the middle and the Activity panel. */
  traffic?: boolean;
  /** For tests: Traffic's API. */
  trafficApi?: TrafficApi;
  /** Show Chat (#1034) under the top bar instead of the rail, the middle and the Activity panel. */
  chat?: boolean;
  /** For tests: Chat's API. */
  chatApi?: ChatApi;
}

// Memoized so the held state, which keeps its identity between updates, stops a parent render from redrawing it.
// The respond provider sits above the view so the wall itself can read who is signed in (#245).
export const FleetView = memo(function FleetView(props: FleetViewProps) {
  const respondFlags = props.state.features.respond === true && props.state.features["activity-feed"] !== false;
  return (
    <ActivityOutputFlag.Provider value={props.state.features["activity-output"] === true}>
    <BackgroundOutputFlag.Provider value={props.state.features["background-output"] === true}>
      <RespondProvider flagsOn={respondFlags} diffOn={props.state.features["file-diff"] === true} historyOn={props.state.features["activity-history"] === true} recordingOn={props.state.features["session-recording"] === true} peersOn={props.state.features["peer-messaging"] === true} myUsageOn={props.state.features["my-usage"] === true} askAlways api={props.respondApi}>
        <SessionReadsProvider rev={props.state.readsRev}>
        <RequestReadsProvider rev={props.state.readsRev}>
        <ReplayReadsProvider rev={props.state.replayRev}>
          <FleetViewBody
            state={props.state}
            updateEvery={props.updateEvery}
            onUpdateEvery={props.onUpdateEvery}
            board={props.board}
            myReporters={props.myReporters}
            myUsage={props.myUsage}
            usageClient={props.usageClient}
            peersApi={props.peersApi}
            credentialsApi={props.credentialsApi}
            groupNoticesApi={props.groupNoticesApi}
            traffic={props.traffic}
            trafficApi={props.trafficApi}
            chat={props.chat}
            chatApi={props.chatApi}
          />
        </ReplayReadsProvider>
        </RequestReadsProvider>
        </SessionReadsProvider>
      </RespondProvider>
    </BackgroundOutputFlag.Provider>
    </ActivityOutputFlag.Provider>
  );
});

function FleetViewBody({ state, updateEvery = 2, onUpdateEvery, board = false, myReporters = false, myUsage = false, usageClient: usageClientProp, peersApi: peersApiProp, brainApi: brainApiProp, brainSwitchesApi: switchesProp, credentialsApi: credentialsProp, groupNoticesApi: groupNoticesProp, traffic = false, trafficApi: trafficApiProp, chat = false, chatApi: chatApiProp }: FleetViewProps) {
  // My reporters and Traffic draw no wall. Traffic is one page under the top bar; My reporters keeps the rail and the Activity panel (#446).
  const consolePage = myReporters || myUsage || traffic || chat;
  const now = useNow(updateEvery * 1000);
  const theme = useTheme();
  // The single-key shortcuts are off until a person turns them on, per browser (#636).
  const [shortcuts, setShortcuts] = useShortcuts();
  // The open orchestrator is kept in the address (`#/?open=<id>`), as History's opened session is (#195).
  const [sel, setSel] = useState<string | null>(() => openIn(window.location.hash));
  const selRef = useRef(sel);
  // A recording opened as a replay (`#/?open=<id>&replay`, #353): the page that stands in for the orchestrator's, even for a session that ended.
  const [replaying, setReplaying] = useState(() => replayIn(window.location.hash) !== null);
  const [selAgent, setSelAgent] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [filter, setFilter] = useState<{ status: StatusFilter; q: string }>({ status: "all", q: "" });
  const [sort, setSort] = useState<SortKey>("status");
  const [evShow, setEvShow] = useState(PAGE);
  const [aSort, setASort] = useState<AgentSort>({ key: null, dir: 1 });
  const [notice, setNotice] = useState<string | null>(null);
  const cols = useRef<HTMLDivElement>(null);
  const container = useCallback(() => cols.current, []);
  const resize = useResizable(container);
  const panes = usePanes(board ? "board" : myReporters ? "reporters" : myUsage ? "usage" : chat ? "chat" : "fleet");
  const idle = useIdle(panes.wall);
  const visible = usePageVisible();
  const root = useRef<HTMLDivElement>(null);
  useHeartbeat(root, visible);
  const fullscreen = useRef(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const all = useMemo(() => Object.values(state.sessions), [state.sessions]);
  const live = all.filter((s) => !state.leaving[s.id]);
  const sorted = useMemo(() => sortSessions(all, sort), [all, sort]);
  const showDetached = state.wall.showBackgroundSessions;
  /** The notice just closed, for the confirmation; `until` is the release an update notice was closed for. */
  const [closed, setClosed] = useState<{ name: string; until?: string; once?: boolean } | null>(null);
  const sets = splitDetached(sorted, now, showDetached);
  // The people view (#34) switches on once any live session belongs to a named person.
  const people = usePeoplePrefs();
  const pins = usePins();
  const [pf, setPf] = useState<PeopleFilter>(NO_FILTER);
  const active = peopleActive(live);
  // Who "me" is comes from the browser's sign-in (#245): a signed-in person, never Admin. Signed out there is no "me".
  const signedIn = useRespond()?.me;
  // The id decides which sessions are mine (#1284); the admin secret has none.
  const me: MeRef | null = signedIn?.signedIn && signedIn.name && typeof signedIn.id === "number" && signedIn.name.toLowerCase() !== ADMIN.toLowerCase() ? { id: signedIn.id, name: signedIn.name } : null;
  // My reporters (#415): read while orchestrator messaging is on and a person is signed in, so the top bar can say how many
  // requests wait; often while the page is open. The admin secret has no reporters of its own.
  const peersOn = state.features["peer-messaging"] === true;
  const peers = useMyPeers(peersApiProp ?? peersApi, peersOn && me !== null, myReporters, state.chatRev);
  // The reporters the server refuses (#684): read only while My reporters is open, and with messaging on or off.
  const refused = useRefusedReporters(peersApiProp ?? peersApi, myReporters && me !== null);
  // Direct Messages concluded because an agent in them ended (#1283): a notice each on the wall, read again whenever the console's chat signal moves.
  // The Chat page draws from the same list, so it is read here once for both (#1311). It is also read for a signed-in Admin with no person of their own on Chat, as the page did.
  const concluded = useConcluded(chatApiProp ?? chatApi, peersOn && (me !== null || (chat && signedIn?.signedIn === true)), state.chatRev);
  const chatNow = useDayNow(now);
  // A remembered Me means nothing without a sign-in, so the wall is grouped by People until someone signs in.
  const groupBy: GroupBy = people.prefs.groupBy === "me" && !me ? "people" : people.prefs.groupBy;
  const peopleFilter: PeopleFilter = groupBy === "me" && me && active ? meFilter(me) : pf;
  const peopleShown = active ? filterByPeople(sets.shown, peopleFilter) : sets.shown;
  const shown = filterSessions(peopleShown, filter);
  const split: Split = {
    running: live.filter((s) => s.status === "running").length,
    // A session idle on background work is not waiting on the person (#119).
    waiting: live.filter((s) => s.status === "waiting" && !idleOnBackground(s)).length,
    stale: live.filter((s) => s.status === "stale").length,
  };
  const reporters = reportersLive(state.sessions, state.leaving);
  const outdated = live.filter((s) => s.compat === "outdated").length;
  const newer = live.filter((s) => s.compat === "newer").length;
  const stopped = useStoppedFeatures();
  const ready = state.phase !== "loading";
  // A pin for a session that ended or was removed is dropped, so no stale pin is left for a session that never returns (#496).
  const { prune: prunePins } = pins;
  useEffect(() => {
    if (ready) prunePins(new Set(Object.keys(state.sessions)));
  }, [ready, state.sessions, prunePins]);
  const enteringSession = useEntering(all.map((s) => s.id), ready);
  const newEvent = useEntering(state.events.map((e) => e.id), ready);
  // The board and My reporters stand in for an orchestrator's page and show none of it; both clear the selection, below.
  const showsOrchestrator = !board && !consolePage;
  // `sel` can come from the address, so it is looked up as an own key: `#/?open=constructor` must not find Object's.
  const selSession = sel && Object.hasOwn(state.sessions, sel) ? state.sessions[sel] : null;
  const selGone = sel && Object.hasOwn(state.gone, sel) ? state.gone[sel] : null;
  const selected = showsOrchestrator ? selSession : null;
  // The page's name (the chip) and description (the banner) come from one place (#1209).
  const pageKey: PageKey = myReporters ? "myReporters" : myUsage ? "myUsage" : traffic ? "traffic" : chat ? "chat" : board ? "board" : selected ? "orchestrator" : "fleet";
  const info = PAGE_INFO[pageKey];

  // One page, many routes: the title says which one is on screen (#636). History and Admin set their own.
  const pageTitle = board ? `${APP_NAME} board` : myReporters ? `${APP_NAME} my reporters` : myUsage ? `${APP_NAME} my usage` : traffic ? `${APP_NAME} traffic` : chat ? `${APP_NAME} chat` : replaying && sel ? `Replay of ${selSession?.name ?? sel} - ${APP_NAME}` : selected ? `${selected.name} - ${APP_NAME}` : APP_NAME;
  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  const { prefs } = people;
  const spendByOwner = state.kpis?.costTodayByOwner ?? [];
  const units: Unit[] = active ? orderUnits(buildUnits(sorted, groupBy, spendByOwner, me), prefs.order) : [];
  // A person in several groups is in several bands, so picking one group leaves only its band, as the other bands would show the same cards (#1491).
  const shownUnits = peopleFilter.group ? units.filter((u) => u.key === peopleFilter.group) : units;
  const pickUnit = (u: Unit) => {
    const asGroup = u.kind === "group" || u.kind === "nogroup";
    setPf((cur) => (asGroup ? { person: null, group: cur.group === u.key ? null : u.key } : { person: cur.person === u.key ? null : u.key, group: null }));
  };
  const wallPeople: WallPeople | undefined = active
    ? {
        bar: {
          groupBy,
          onGroupBy: (g) => {
            people.setPrefs({ groupBy: g });
            setPf(NO_FILTER);
          },
          order: prefs.order,
          onOrder: (o) => people.setPrefs({ order: o }),
          canMe: !!me,
        },
        groupBy,
        units: shownUnits,
        machines: machineLabels(sorted),
        total: state.kpis?.costToday ?? 0,
        collapsed: new Set(prefs.collapsed),
        onToggleBand: people.toggleBand,
      }
    : undefined;
  const railPeople: RailPeople | undefined = active
    ? { groupBy, units: shownUnits, picked: pf.person ?? pf.group, onPick: pickUnit, visible: new Set(filterByPeople(sorted, peopleFilter).map((s) => s.id)) }
    : undefined;

  // A selected session that leaves the live set clears the selection, with a message, and the address goes back to the wall's.
  // An address naming a session the fleet never had lands on the wall the same way.
  useEffect(() => {
    // A replay is reached for a session that ended too, so it is not told the session left.
    if (!sel || replaying) return;
    if (selGone || (ready && !selSession)) {
      const name = selSession?.name ?? "That session";
      setNotice(
        selGone || selSession
          ? `${name} ${selGone === "dropped" ? "stopped reporting" : "ended"} and left the fleet.`
          : "That session is not in the fleet. Sessions that ended are listed in History.",
      );
      selRef.current = null;
      setSel(null);
      setSelAgent(null);
      if (openIn(window.location.hash) === sel) window.history.replaceState(null, "", fleetHash(null));
    }
  }, [sel, selGone, selSession, ready, replaying]);

  // Back, Forward and a link to another address (the logo is one) open the orchestrator the address names.
  useEffect(() => {
    const onNav = () => {
      const open = openIn(window.location.hash);
      setReplaying(replayIn(window.location.hash) !== null);
      if (open === selRef.current) return;
      selRef.current = open;
      setSel(open);
      setSelAgent(null);
    };
    window.addEventListener("popstate", onNav);
    window.addEventListener("hashchange", onNav);
    return () => {
      window.removeEventListener("popstate", onNav);
      window.removeEventListener("hashchange", onNav);
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  const flashRow = useCallback((id: string | null) => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
    setFlash(null);
    if (!id) return;
    (window.requestAnimationFrame ?? ((cb: () => void) => setTimeout(cb, 16)))(() => setFlash(id));
    flashTimer.current = setTimeout(() => setFlash(null), 1700);
  }, []);

  // Opening the board or My reporters leaves any orchestrator page behind, so a session that ends later does not raise a notice there (#446).
  useEffect(() => {
    if (!board && !myReporters && !myUsage && !chat) return;
    selRef.current = null;
    setSel(null);
    setSelAgent(null);
  }, [board, myReporters, myUsage, chat]);

  /**
   * Opens an orchestrator, or the wall for `null`, and writes it to the address. Opening one from the wall pushes an entry so
   * Back returns to the wall; moving to another replaces it; closing one goes back to the wall's entry when the console
   * pushed it, and replaces the address otherwise (a reload or a shared link).
   */
  const open = (id: string | null, agent: string | null = null) => {
    const shown = openIn(window.location.hash);
    // Opening any session, the one in the replay included, leaves the replay for the orchestrator's page.
    const wasReplay = replayIn(window.location.hash) !== null;
    selRef.current = id;
    setSel(id);
    setSelAgent(agent);
    setNotice(null);
    setReplaying(false);
    // Opening a session, or the fleet, from the board, My reporters or Traffic leaves that page; the selection is made before the route changes.
    if (board || consolePage) window.location.hash = fleetHash(id);
    else if (id === shown && !wasReplay) return;
    else if (id === null) {
      if (window.history.state?.open) window.history.back();
      else window.history.replaceState(null, "", fleetHash(null));
    } else if (shown === null) window.history.pushState({ open: true }, "", fleetHash(id));
    else window.history.replaceState(wasReplay ? null : window.history.state, "", fleetHash(id));
  };
  const selectSession = (id: string | null) => open(id);
  const onCloseNotice = (n: NoticeItem) => {
    // A concluded Direct Message is dismissed on its own; the kind is switched off in Admin > Settings (#1283).
    if (n.id.startsWith(CONCLUDED_PREFIX)) {
      void concluded.dismiss(n.id.slice(CONCLUDED_PREFIX.length)).then((why) => (why === null ? setClosed({ name: n.name, once: true }) : setNotice(`Could not close the notice: ${why}. Try again.`)));
      return;
    }
    const version = n.id === UPDATE_NOTICE_ID ? state.wall.update?.latest : undefined;
    (version ? closeUpdateNotice(version) : closeNotice(n.id))
      .then(() => setClosed({ name: n.name, until: version }))
      .catch((err: Error) => setNotice(`Could not close the notice: ${err.message}. Try again.`));
  };
  // The confirmation is a notice in the lower-right corner like the rest; it clears itself after about 9 seconds and waits while the pointer or focus is on it (WCAG 2.2.1).
  useCornerNotices(closed ? [closedNotice(closed, () => setClosed(null))] : []);
  // A change to a group channel the person is owed a notice of (#1488), on any page, until they dismiss it.
  const groupNotices = <GroupNotices api={groupNoticesProp ?? groupNoticesApi} on={me !== null} rev={state.groupNoticesRev} />;

  const onRemove = (id: string) => {
    removeSession(id).catch((err: Error) => setNotice(`Could not remove the session: ${err.message}. Try again.`));
  };
  const selectAgent = (id: string) => {
    setSelAgent(id);
    flashRow(null);
  };
  const openEvent = (e: ActivityView) => {
    const s = state.sessions[e.sessionId];
    if (!s || state.gone[e.sessionId]) return;
    const agent = e.agentId && s.agents.some((a) => a.id === e.agentId) ? e.agentId : null;
    open(e.sessionId, agent);
    flashRow(agent);
    const side = document.querySelector(".podium .side");
    if (side) side.scrollTop = 0;
  };
  const onAgentSort = (key: AgentSortKey | null) => {
    setASort((cur) => (key === null ? { key: null, dir: 1 } : cur.key === key ? { key, dir: cur.dir === 1 ? -1 : 1 } : { key, dir: defaultAgentDir(key) }));
  };

  // A collapsed pane keeps a slim 24 px strip with its tab; its saved width comes back when it opens again.
  const colStyle = {
    ...(panes.collapsed.left
      ? { ["--rail-w" as string]: "24px" }
      : resize.widths.rail !== undefined ? { ["--rail-w" as string]: `${resize.widths.rail}px` } : {}),
    ...(panes.collapsed.right
      ? { ["--side-w" as string]: "24px" }
      : resize.widths.side !== undefined ? { ["--side-w" as string]: `${resize.widths.side}px` } : {}),
  };

  const { enterWall, exitWall } = panes;
  // Fullscreen is only ever asked for from the click on the wall mode button, and a refusal changes nothing.
  const startWall = (fromClick: boolean) => {
    enterWall();
    if (!fromClick) return;
    const refused = () => {
      fullscreen.current = false;
    };
    fullscreen.current = true;
    if (typeof document.documentElement.requestFullscreen === "function") {
      document.documentElement.requestFullscreen().catch(refused);
    } else {
      refused();
    }
  };
  const stopWall = exitWall;
  // Wall mode ends by any route (button, Esc, opening a pane from its tab), so fullscreen is released here.
  useEffect(() => {
    if (!panes.wall && fullscreen.current) {
      fullscreen.current = false;
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => undefined);
    }
  }, [panes.wall]);
  // Leaving fullscreen with the browser's own Esc also leaves wall mode.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && fullscreen.current) {
        fullscreen.current = false;
        exitWall();
      }
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [exitWall]);

  const { toggle } = panes;
  // In the top bar's own row while it is open, floating in the corner once it is collapsed. My reporters and Traffic have no
  // wall to show, so they offer none (#415, #417); a wall left on from before still shows its way out.
  const wallButton = panes.wall ? (
    <button type="button" className="btn wall-exit" data-wall-control onClick={stopWall} aria-label="Exit wall mode" title="Exit wall mode (Esc)">
      Exit wall mode
    </button>
  ) : consolePage ? null : (
    <button type="button" className="btn wall-enter" data-wall-control onClick={() => startWall(true)} aria-label="Enter wall mode" title={`Collapse everything for a wall display${shortcuts ? " (w)" : ""}`}>
      Wall mode
    </button>
  );
  useHotkeys((e) => {
    // A wall left on from before still leaves with Esc, on My reporters too, as its Exit button says. Esc is not a printable key, so it needs no switch.
    if (e.key === "Escape") {
      if (panes.wall) stopWall();
      return;
    }
    // Every other key is one printable character (WCAG 2.1.4): it does nothing until Shortcuts is turned on (#636).
    if (!shortcuts) return;
    if (e.key === "\\") toggle("top");
    // Traffic draws no rail or side panel, so their keys do nothing there; the top bar's still works (#415). Chat keeps both, as the Board does.
    else if (traffic) return;
    else if (e.key === "[") toggle("left");
    else if (e.key === "]") toggle("right");
    // My reporters and Chat have no wall to show, so w does nothing there (#415, #446, #1034).
    else if (myReporters || myUsage || chat) return;
    else if (e.key === "w" || e.key === "W") (panes.wall ? stopWall : () => startWall(false))();
  });

  return (
    <div ref={root} data-wall={panes.wall ? "" : undefined} className={`podium${panes.wall ? " wall-on" : ""}${idle ? " idle" : ""}${visible ? "" : " paused"}`}>
      {panes.collapsed.top && wallButton && (
        <div className="wall-ctl" data-wall-control>
          {wallButton}
        </div>
      )}
      <div className="app">
        <TopBar
          page={info.name}
          myReporters={me !== null ? { count: peers.data ? peers.data.requests.length : null, current: myReporters, off: !peersOn } : undefined}
          chat={peersOn ? { current: chat } : undefined}
          phase={state.phase}
          reporters={reporters}
          outdated={outdated}
          stopped={stopped}
          newer={newer}
          collapsed={panes.collapsed.top}
          onCollapse={() => toggle("top")}
          wall={wallButton}
          onFleet={() => selectSession(null)}
        />
        {panes.collapsed.top && (
          <div className={`strip${state.phase === "disconnected" ? " bad" : ""}`}>
            <TopBarTab collapsed onToggle={() => toggle("top")} />
          </div>
        )}
        {state.phase === "disconnected" ? (
          <div className="banner bad" role="alert">
            <b>Lost the connection to the Podium server.</b> Retrying every 2 seconds. Numbers below are frozen until it reconnects.
          </div>
        ) : state.phase === "loading" && state.error ? (
          <div className="banner bad" role="alert">
            <b>Cannot reach the Podium server.</b> Start it with <code>npm run dev</code> (or <code>npm run dev -w server</code>); this page connects by itself.
          </div>
        ) : panes.collapsed.top ? null : (
          <PageBanner
            name={info.name}
            description={myReporters ? myReportersDescription((peers.data?.reporters.length ?? 0) > 0) : info.description}
            wall={{ theme, shortcuts, onShortcuts: setShortcuts, every: updateEvery, onEvery: onUpdateEvery }}
            more={chat && peersOn && signedIn?.signedIn ? { label: "Chat privacy and controls", tip: "Click to learn about chat privacy and controls", children: <ChatRules /> } : undefined}
          />
        )}
        {traffic ? (
          <TrafficPage me={signedIn ?? null} peersOn={peersOn} sessions={state.sessions} peers={peers} api={trafficApiProp ?? trafficApi} now={now} />
        ) : (
        <div className="cols" ref={cols} style={colStyle}>
          <Rail
            sessions={sorted}
            selected={showsOrchestrator ? sel : null}
            onSelect={(id) => {
              // "All orchestrators" also drops a person or group picked in the list.
              if (id === null) setPf(NO_FILTER);
              selectSession(id);
            }}
            split={split}
            entering={enteringSession}
            leaving={state.leaving}
            liveCount={live.length}
            onRemove={onRemove}
            version={state.server?.version ?? null}
            build={state.server?.build ?? null}
            nightly={state.server?.nightly ?? null}
            collapsed={panes.collapsed.left}
            people={railPeople}
          />
          <PaneEdgeTab side="left" collapsed={panes.collapsed.left} onToggle={() => toggle("left")} shortcuts={shortcuts} />
          <div className="mid">
            {chat ? (
              <ChatPage me={signedIn ?? null} peersOn={peersOn} sessions={state.sessions} rev={state.chatRev} api={chatApiProp ?? chatApi} now={chatNow} concluded={concluded} openWith={chatWith(window.location.hash)} />
            ) : myUsage ? (
              <MyUsagePage me={signedIn ?? null} on={state.phase === "loading" ? null : state.features["my-usage"] === true} client={usageClientProp} />
            ) : myReporters ? (
              <MyReportersPage me={signedIn ?? null} peersOn={peersOn} peers={peers} refused={refused} api={peersApiProp ?? peersApi} brain={brainApiProp ?? (peersApiProp ? undefined : brainApi)} switches={switchesProp ?? (peersApiProp ? undefined : brainSwitchesApi)} brainOn={state.features.brain === true} brainAccessRev={state.brainAccessRev} credentials={credentialsProp ?? (peersApiProp ? undefined : credentialsApi)} credentialsRev={state.credentialsRev} now={now} notice={notice} sessions={all} />
            ) : (
              <main className="main" id="podium-main">
                {/* An open orchestrator and a replay carry their own h1; the wall and the board get one a screen reader can find (#636). */}
                {!selected && !(replaying && sel) && <h1 className="vh">{board ? "Board" : "Fleet"}</h1>}
                {notice && (
                  <div className="callout notice" role="status">
                    <div>{notice}</div>
                  </div>
                )}
                {state.phase === "loading" && !state.error ? (
                  <div className="none">Connecting to the Podium server…</div>
                ) : board ? (
                  <Board sessions={peopleShown} narrowed={peopleShown.length < sorted.length} kpis={state.kpis} me={me} onOpen={selectSession} />
                ) : replaying && sel ? (
                  <LazyBoundary key={sel}>
                    <Suspense fallback={<div className="none" role="status">Loading…</div>}>
                      <ReplayPage id={sel} session={selSession} now={now} />
                    </Suspense>
                  </LazyBoundary>
                ) : selected ? (
                  <FocusView
                    s={selected}
                    now={now}
                    config={state.config}
                    sort={aSort}
                    onSort={onAgentSort}
                    selectedAgent={selAgent}
                    flashAgent={flash}
                    onAgent={selectAgent}
                    onRemove={onRemove}
                    showHarness={mixedHarnesses(all)}
                    chat={peersOn}
                  />
                ) : (
                  <Wall
                    showHarness={mixedHarnesses(all)}
                    sessions={shown}
                    totalLive={all.length}
                    kpis={state.kpis}
                    split={split}
                    filter={filter}
                    onFilter={setFilter}
                    sort={sort}
                    onSort={setSort}
                    cleared={state.clearedToday}
                    now={now}
                    config={state.config}
                    entering={enteringSession}
                    leaving={state.leaving}
                    onOpen={selectSession}
                    onRemove={onRemove}
                    machineTitle={state.wall.cardTitleMachine === true}
                    pins={{ list: pins.pins, onToggle: pins.toggle }}
                    detached={{
                      count: sets.hidden.length,
                      costUsd: sets.hidden.reduce((n, s) => n + (s.costUsd ?? 0), 0),
                      show: showDetached,
                      onToggle: () =>
                        setShowBackgroundSessions(!showDetached).catch((err: Error) => setNotice(`Could not change the setting: ${err.message}. Try again.`)),
                    }}
                    noticeOn={(id) => state.wall.notices[id] !== false}
                    onCloseNotice={onCloseNotice}
                    concluded={concluded.items}
                    update={state.wall.update}
                    runningVersion={state.server ? labelOf({ version: state.server.version, build: state.server.build, nightly: state.server.nightly }) : null}
                    people={wallPeople}
                  />
                )}
              </main>
            )}
            {/* My reporters and My usage show no legend (#446, #726). */}
            {!myReporters && !myUsage && !chat && <Legend />}
          </div>
          <PaneEdgeTab side="right" collapsed={panes.collapsed.right} onToggle={() => toggle("right")} shortcuts={shortcuts} />
          <SidePanel
            events={state.events}
            sessions={state.sessions}
            gone={state.gone}
            selected={selected}
            selectedAgent={selAgent}
            shown={evShow}
            onShown={setEvShow}
            isNew={newEvent}
            onOpenEvent={openEvent}
            onAgent={selectAgent}
            onBack={() => setSelAgent(null)}
            now={now}
            activityFeedOn={state.features["activity-feed"] !== false}
            collapsed={panes.collapsed.right}
          />
          {!panes.collapsed.left && <ResizeHandle panel="rail" r={resize} container={container} label="Resize orchestrator list" />}
          {!panes.collapsed.right && <ResizeHandle panel="side" r={resize} container={container} label="Resize activity panel" />}
        </div>
        )}
      </div>
      <RespondHost sessions={state.sessions} now={now} adminFeedOn={state.features["activity-feed"] !== false} />
      {groupNotices}
      <NoticeCorner />
    </div>
  );
}
