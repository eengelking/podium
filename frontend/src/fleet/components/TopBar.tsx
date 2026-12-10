import type { ReactNode } from "react";
import type { Phase } from "../store";
import { BrandLink } from "./BrandLink";
import { CertPill } from "./CertPill";
import { ConnectionPill } from "./ConnectionPill";
import { TopBarSignIn, type MyReportersLink } from "./SignIn";
import { TopBarTab } from "./TopBarTab";
import { useRespond } from "../useRespond";
import { HARNESS_UPDATES_HASH } from "../stoppedFeatures";

export function TopBar(props: {
  page: string;
  phase: Phase;
  reporters: number;
  outdated?: number;
  /** Features that stopped after a harness update (#724), shown to an unlocked Admin only; 0 or absent shows nothing. */
  stopped?: number;
  newer?: number;
  collapsed?: boolean;
  onCollapse?: () => void;
  wall?: ReactNode;
  onFleet?: () => void;
  /** The My reporters link (#415), while a person is signed in; with messaging off it shows only for an Admin's read (#1389). Left off on its own page. */
  myReporters?: MyReportersLink;
  /** The My memories link (#1402), while a person is signed in and the Admin's Brain flag is on. `current` on its own page, where the link is left off. */
  myMemories?: { current: boolean };
  /** The Chat link (#1034, it replaces Traffic's #417), while orchestrator messaging is on; `current` on the Chat page, where the link is left off. */
  chat?: { current: boolean };
}) {
  const { phase, reporters } = props;
  // Admin is offered only to a signed-in Administrator (#215). The server checks it again; hiding the button is not the gate.
  const me = useRespond()?.me;
  const admin = me?.admin === true;
  // My usage (#726) is offered to a signed-in person while the Admin's setting is on. The server checks it again; hiding the button is not the gate.
  const myUsage = me?.signedIn === true && me.myUsage === true ? { current: props.page === "My usage" } : undefined;
  return (
    <header className="top" id="podium-top" hidden={props.collapsed}>
      <BrandLink />
      <span className="pill" data-testid="page-pill">{props.page}</span>
      {/* Do not add anything to the right of the connection pill below. Its text changes width with the
          reporter count, so everything after it would shift. Leave that space empty for now. */}
      <ConnectionPill phase={phase} reporters={reporters} />
      {/* The certificate countdown (#586) sits with the update pills below, after the connection pill, as the accepted mockup shows. */}
      <CertPill />
      {!!props.outdated && (
        <span className="pill warn" role="status" title="Update the podium-reporter mod from eengelking-marketplace">
          <span className="dot warn" aria-hidden="true" />
          {props.outdated} reporter{props.outdated === 1 ? "" : "s"} need{props.outdated === 1 ? "s" : ""} an update
        </span>
      )}
      {!!props.stopped && (
        <a className="pill warn" href={HARNESS_UPDATES_HASH} title="Open Admin > Reporting > Harness updates">
          <span className="dot warn" aria-hidden="true" />
          {props.stopped} feature{props.stopped === 1 ? "" : "s"} stopped after a harness update
        </a>
      )}
      {!!props.newer && (
        <span className="pill warn" role="status" title="Upgrade the Podium server">
          <span className="dot warn" aria-hidden="true" />
          {props.newer} reporter{props.newer === 1 ? "" : "s"} newer than the server
        </span>
      )}
      <span className="spacer" />
      {/* Fleet goes back to the wall (#346), clearing an open orchestrator too; it is a link so it still works in a new tab. The wall's own pill names it, so it is left off there. */}
      {props.page !== "Fleet" && (
        <a
          className="btn"
          href="#/"
          onClick={(e) => {
            if (!props.onFleet || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            props.onFleet();
          }}
        >
          Fleet
        </a>
      )}
      {/* The Board page's own pill names it, so the button is left off there. */}
      {props.page !== "Board" && (
        <a className="btn" href="#/board">
          Board
        </a>
      )}
      {/* History's own pill names it, so the button is left off there (#452). */}
      {props.page !== "History" && (
        <a className="btn" href="#/history">
          History
        </a>
      )}
      {/* Chat (#1034) replaces Traffic and shows only while orchestrator messaging is on. Its own page's pill names it, so the button is left off there (#468). */}
      {props.chat && !props.chat.current && (
        <a className="btn" href="#/chat">
          Chat
        </a>
      )}
      {props.wall}
      {/* The Admin page's own pill names it (#468). */}
      {admin && props.page !== "Admin" && (
        <a className="btn" href="#/admin" title="People, groups, reporters, settings, model prices, spend and the Admin log">
          Admin
        </a>
      )}
      {/* Sign in to respond (#206) stays at the far end, after a divider, so nothing before it moves on signing in or out. */}
      <TopBarSignIn myReporters={props.myReporters} myMemories={props.myMemories} myUsage={myUsage} />
      {/* Out of the flex row (absolute, at 50% of the bar), so nothing above can collide with it or move it as the pills' text changes (#91, #402). */}
      {props.onCollapse && <TopBarTab collapsed={false} onToggle={props.onCollapse} />}
    </header>
  );
}
