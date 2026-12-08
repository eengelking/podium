import { useEffect } from "react";
import { useRespond } from "../useRespond";
import { useSharedFleet, type UseFleetOptions } from "../useFleet";
import { useMyPeers } from "../useMyPeers";
import { peersApi as livePeersApi, type PeersApi } from "../respondApi";
import { ADMIN } from "../people";
import { RequestReadsProvider } from "../requestReads";
import { reportersLive } from "../store";
import { TopBar } from "./TopBar";

/**
 * The shared top bar for a page that has no wall of its own (History #452, Admin #468). It reads the console's one stream
 * and sign-in (Console.tsx), so the stream's ticks redraw the bar and not the page below, and gives the bar what it reads: the
 * live reporter count, the connection, who is signed in, and the Chat and My reporters links while orchestrator messaging is
 * on. There is no Hide top bar or wall button here: the page has no wall, and the bar is one line.
 */
export function StreamTopBar({ page, base, fleetOptions, peersApi, onSignInChange }: { page: string; base?: string; fleetOptions?: UseFleetOptions; peersApi?: PeersApi; onSignInChange?: (signedIn: boolean) => void }) {
  const fleet = useSharedFleet({ ...(base ? { base } : {}), ...fleetOptions });
  return (
    <RequestReadsProvider rev={fleet.readsRev}>
      <Bar page={page} fleet={fleet} peersApi={peersApi} onSignInChange={onSignInChange} />
    </RequestReadsProvider>
  );
}

function Bar({ page, fleet, peersApi = livePeersApi, onSignInChange }: { page: string; fleet: ReturnType<typeof useSharedFleet>; peersApi?: PeersApi; onSignInChange?: (signedIn: boolean) => void }) {
  const signedIn = useRespond()?.me;
  const me = signedIn?.signedIn && signedIn.name && signedIn.name.toLowerCase() !== ADMIN.toLowerCase() ? signedIn.name : null;
  // A page that shows more to a signed-in person (History's kept recordings) reads again when the sign-in changes.
  const isIn = signedIn?.signedIn === true;
  useEffect(() => {
    onSignInChange?.(isIn);
  }, [isIn, onSignInChange]);
  const peersOn = fleet.features["peer-messaging"] === true;
  const peers = useMyPeers(peersApi, peersOn && me !== null, false);
  return (
    <TopBar
      page={page}
      phase={fleet.phase}
      reporters={reportersLive(fleet.sessions, fleet.leaving)}
      myReporters={me !== null ? { count: peers.data ? peers.data.requests.length : null, current: false, off: !peersOn } : undefined}
      chat={peersOn ? { current: false } : undefined}
    />
  );
}
