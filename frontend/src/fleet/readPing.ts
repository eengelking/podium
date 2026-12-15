// How often an Admin's open read tells the server it is still open, so the people it belongs to keep seeing it (PROJECT.md "An Admin Never Reads in Silence").
// The server counts a read live for twice this. A test server shortens its window behind PODIUM_TEST_TIMINGS=1 and sends half of it in the snapshot's config (#1623,
// DECISIONS 50); a real server sends none, and the page pings every 15 seconds. Every page that pings an open read takes its interval from here.
import { useContext } from "react";
import { SharedFleet } from "./useFleet";

/** The interval when the server gives none: half of the server's 30 seconds. */
export const READ_PING_MS = 15_000;

/** The interval an open read pings at: the server's, from the snapshot, or the default outside the console and before the first snapshot. */
export function useReadPingMs(): number {
  const ms = useContext(SharedFleet)?.config.readPingMs;
  return typeof ms === "number" && ms > 0 ? ms : READ_PING_MS;
}
