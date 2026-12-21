// What every page of the console shares, mounted once above the route switch (#1547): the one stream, the sign-in, the places that raise notices and the corner that
// draws them, so a notice shows on any page, whether or not the person has opened the page it concerns. A page drawn without it (a test of one page) wraps itself;
// inside it, `Console` adds nothing, so there is one stream and one of each source in a tab.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import "./fleet.css";
import { CredentialNotices } from "./CredentialHistory";
import { AccessNotices } from "./AccessNotices";
import { MemoryReadNotices } from "./MemoryReadNotices";
import { GroupNotices } from "./GroupNotices";
import { PinNotices } from "./PinNotices";
import { chatApi as liveChatApi, undeliveredWords, type ChatApi, type Concluded } from "./chatData";
import { NoticeCorner } from "./components/NoticeCorner";
import { resetNoticeBoard, sayStatus, useCornerNotices, type CornerNotice } from "./components/noticeStore";
import { useDismissed } from "./sessionReads";
import { CONCLUDED_NOTICE_ID, closedNotice, type ClosedNotice } from "./components/wallNotices";
import { fmtUsd } from "./format";
import { splitDetached } from "./logic";
import { ADMIN } from "./people";
import { ProjectNotices } from "./ProjectNotices";
import { accessNoticesApi as liveAccessNoticesApi, memoryNoticesApi as liveMemoryNoticesApi, requestsApi as liveRequestsApi, type RequestsApi, type MemoryNoticesApi, credentialsApi as liveCredentialsApi, groupNoticesApi as liveGroupNoticesApi, type AccessNoticesApi, type CredentialsApi, type GroupNoticesApi, type RespondApi } from "./respondApi";
import type { FleetState } from "./store";
import { useConcluded, type ConcludedRead } from "./useConcluded";
import { closeNotice, closeUpdateNotice, setShowBackgroundSessions, SharedFleet, useFleet, type UseFleetOptions } from "./useFleet";
import { useNow } from "./useNow";
import { personKey, SignedInPerson, SignInTurn } from "./signInTurn";
import { RespondProvider, useRespond } from "./useRespond";
import type { RespondMe } from "./types";
import { labelOf } from "./versionLabel";

/** The concluded Direct Messages, read once for the notices and for Chat's open thread (#1311). Null outside the console. */
const ConcludedContext = createContext<ConcludedRead | null>(null);

export const useConsoleConcluded = (): ConcludedRead => useContext(ConcludedContext)!;

export interface ConsoleProps {
  children: ReactNode;
  /** For tests: a given state instead of the stream. */
  state?: FleetState;
  fleetOptions?: UseFleetOptions;
  respondApi?: RespondApi;
  chatApi?: ChatApi;
  groupNoticesApi?: GroupNoticesApi;
  accessNoticesApi?: AccessNoticesApi;
  memoryNoticesApi?: MemoryNoticesApi;
  /** The notices of the project requests, flags and asks to maintain (#1404). */
  projectNoticesApi?: RequestsApi;
  /** Null reads no credential notices. */
  credentialsApi?: CredentialsApi | null;
  /** Chat is on screen: its list of concluded messages is read for a signed-in Admin too, as the page needs it. */
  chat?: boolean;
  /** Which page is on screen: the sign-in is asked again when it changes. */
  page?: string;
}

export function Console(props: ConsoleProps) {
  const inside = useContext(ConcludedContext) !== null;
  return inside ? <>{props.children}</> : <ConsoleRoot {...props} />;
}

function ConsoleRoot(props: ConsoleProps) {
  const live = useFleet(props.fleetOptions, props.state === undefined);
  const fleet = props.state ?? live;
  const on = (id: string) => fleet.features[id] === true;
  return (
    <SharedFleet.Provider value={fleet}>
      <RespondProvider
        flagsOn={on("respond") && fleet.features["activity-feed"] !== false}
        diffOn={on("file-diff")}
        historyOn={on("activity-history")}
        recordingOn={on("session-recording")}
        peersOn={on("peer-messaging")}
        myUsageOn={on("my-usage")}
        askAlways
        api={props.respondApi}
      >
        {props.page !== undefined && <AskAgain page={props.page} />}
        <Sources {...props} />
        <NoticeCorner />
      </RespondProvider>
    </SharedFleet.Provider>
  );
}

/** A page change used to build a new sign-in; the one that lasts asks again instead. */
function AskAgain({ page }: { page: string }) {
  const refresh = useRespond()?.refresh;
  const asked = useRef(page);
  useEffect(() => {
    if (asked.current === page) return;
    asked.current = page;
    void refresh?.();
  }, [page, refresh]);
  return null;
}

/**
 * Counts the changes of who is signed in: a sign-out, an ended sign-in, another person, or a sign-in on a tab that had none. Nothing raised or read before one is left
 * after it. Until the server has said who it is, and while it cannot be reached, nothing has changed.
 */
function useSignInTurn(me: RespondMe | null | undefined): number {
  const who = me ? (me.signedIn ? `${me.id} ${me.name}` : "") : null;
  const [seen, setSeen] = useState({ who, turn: 0 });
  if (who !== null && who !== seen.who) setSeen({ who, turn: seen.who === null ? seen.turn : seen.turn + 1 });
  useLayoutEffect(() => {
    if (seen.turn) resetNoticeBoard();
  }, [seen.turn]);
  return seen.turn;
}

/** Every place that raises a notice a person must see on any page. */
function Sources({ children, chat, chatApi = liveChatApi, groupNoticesApi = liveGroupNoticesApi, accessNoticesApi = liveAccessNoticesApi, memoryNoticesApi = liveMemoryNoticesApi, projectNoticesApi = liveRequestsApi, credentialsApi = liveCredentialsApi }: ConsoleProps) {
  const fleet = useContext(SharedFleet)!;
  const signedIn = useRespond()?.me;
  // A person only: the admin secret has no notices of its own.
  const person = !!signedIn?.signedIn && !!signedIn.name && signedIn.name.toLowerCase() !== ADMIN.toLowerCase();
  const me = person && typeof signedIn.id === "number";
  const peersOn = fleet.features["peer-messaging"] === true;
  const turn = useSignInTurn(signedIn);
  const concluded = useConcluded(chatApi, peersOn && (me || (chat === true && signedIn?.signedIn === true)), fleet.chatRev, turn);
  return (
    <SignInTurn.Provider value={turn}>
      <SignedInPerson.Provider value={personKey(signedIn)}>
        <ConcludedContext.Provider value={concluded}>
          {/* Keyed by the sign-in, so what each holds (a confirmation, rows read, ones being acknowledged) goes with it. */}
          <WallNotices key={`wall ${turn}`} fleet={fleet} concluded={concluded} mine={me ? concluded.items : NONE} />
          <GroupNotices key={`group ${turn}`} api={groupNoticesApi} on={me} rev={fleet.groupNoticesRev} />
          <PinNotices key={`pin ${turn}`} api={chatApi} on={me && peersOn} rev={fleet.chatRev} />
          <AccessNotices key={`access ${turn}`} api={accessNoticesApi} on={me} rev={fleet.accessNoticesRev} />
          <MemoryReadNotices key={`memory ${turn}`} api={memoryNoticesApi} on={me} rev={fleet.accessNoticesRev} />
          <ProjectNotices key={`project ${turn}`} api={projectNoticesApi} on={me} rev={fleet.accessNoticesRev} />
          <CredentialNotices key={`credential ${turn}`} api={credentialsApi ?? undefined} on={person} rev={fleet.credentialsRev} />
          {children}
        </ConcludedContext.Provider>
      </SignedInPerson.Provider>
    </SignInTurn.Provider>
  );
}

const NONE: Concluded[] = [];

/**
 * The notices about the wall itself (SPEC 8.1) and the confirmation after one is closed. Each is Info. The X of Update available and Background sessions dismisses it for
 * this person only, in this browser (#1657); their own buttons, Skip and Turn off, act for everyone (#499), and a concluded Direct Message is dismissed on its own (#1283).
 * A failure is the status line's, never a notice.
 */
function WallNotices({ fleet, concluded, mine }: { fleet: FleetState; concluded: ConcludedRead; mine: Concluded[] }) {
  const now = useNow(2000);
  const dismissed = useDismissed();
  const [closed, setClosed] = useState<ClosedNotice | null>(null);
  const on = (id: string) => fleet.wall.notices[id] !== false;
  const failed = (what: string) => (why: string) => sayStatus(`Could not ${what}: ${why}. Try again.`);
  const notices: CornerNotice[] = [];
  /** Closes one for everyone and says where it went. */
  const close = (id: string, name: string, version?: string) => () => {
    (version ? closeUpdateNotice(version) : closeNotice(id))
      .then(() => setClosed({ name, until: version, turn: Date.now() }))
      .catch((err: Error) => failed("close the notice")(err.message));
  };
  /** The X of a notice that acts for everyone through its own button: it hides it for this person, in this browser, and tells the server nothing. */
  const forMe = (key: string) => () => dismissed.dismiss(key);
  const wallNotice = (n: Pick<CornerNotice, "id" | "name" | "body" | "actions" | "onClose" | "at">) => notices.push({ severity: "info", ...n });

  const { hidden } = splitDetached(Object.values(fleet.sessions), now, false);
  // Kept with how many are hidden, so the note comes back when that number changes (#1657).
  const BG_KEY = `wall|background-sessions|${hidden.length}`;
  if (hidden.length > 0 && on("background-sessions") && !dismissed.has(BG_KEY)) {
    const cost = hidden.reduce((n, s) => n + (s.costUsd ?? 0), 0);
    const show = fleet.wall.showBackgroundSessions;
    wallNotice({
      id: "background-sessions",
      name: "Background sessions",
      body: (
        <>
          <b>
            {hidden.length} background {hidden.length === 1 ? "session" : "sessions"} {show ? "shown" : "hidden"}
          </b>{" "}
          nobody is attached{cost > 0 ? `, ${fmtUsd(cost)} so far` : ""}
        </>
      ),
      actions: (
        <>
          <button type="button" className="btn sm" onClick={() => void setShowBackgroundSessions(!show).catch((err: Error) => failed("change the setting")(err.message))}>
            {show ? "Hide them" : "Show them"}
          </button>
          <button type="button" className="btn sm" onClick={close("background-sessions", "Background sessions")}>
            Turn off
          </button>
        </>
      ),
      onClose: forMe(BG_KEY),
    });
  }
  if (on(CONCLUDED_NOTICE_ID)) {
    for (const c of mine) {
      const name = "Concluded direct messages";
      wallNotice({
        id: `concluded:${c.id}`,
        name,
        at: c.at,
        body: (
          <>
            <b>
              {c.agent} {c.cleared ? "was cleared." : "ended."}
            </b>{" "}
            {c.cleared ? "It is still running under a new session. " : ""}Its direct message with {c.with.join(", ")} was concluded and deleted. A conversation with two or more people stays.{undeliveredWords(c.undelivered)}
          </>
        ),
        onClose: () => void concluded.dismiss(c.id).then((why) => (why === null ? setClosed({ name, once: true, turn: Date.now() }) : failed("close the notice")(why))),
      });
    }
  }
  const update = fleet.wall.update;
  const updateKey = update ? `wall|update-available|${update.latest}` : "";
  if (update && !dismissed.has(updateKey)) {
    const running = fleet.server ? labelOf({ version: fleet.server.version, build: fleet.server.build, nightly: fleet.server.nightly }) : null;
    wallNotice({
      id: "update-available",
      name: "Update available",
      body: (
        <span title={running ? `You are running ${running}` : undefined}>
          <b>Podium {update.latest} is available</b>
        </span>
      ),
      actions: (
        <>
          <a className="btn sm" href={update.url} target="_blank" rel="noopener noreferrer">
            Release notes
          </a>
          <button type="button" className="btn sm" onClick={close("update-available", "Update available", update.latest)}>
            Skip {update.latest}
          </button>
        </>
      ),
      onClose: forMe(updateKey),
    });
  }
  // The confirmation lives here and not on a page, so following its link to Admin > Settings does not lose it.
  if (closed) notices.push(closedNotice(closed, () => setClosed(null)));
  useCornerNotices(notices);
  return null;
}
