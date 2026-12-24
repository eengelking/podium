// Loads /api/fleet/state, keeps an SSE stream open, and applies every message with the pure reducer.
// Six seconds without a message (ticks arrive every 2 s) count as disconnected: the stream is closed
// and reopened, and the snapshot it sends on connect resyncs everything.
import { createContext, useContext, useEffect, useReducer } from "react";
import { fleetReducer, initialState, LEAVE_MS, type FleetState } from "./store";
import type { ActivityView, Kpis, RemovedReason, SessionView, StateBody, WallSettingsView } from "./types";

const SILENCE_MS = 6000;
const RECONNECT_MS = 2000;
/**
 * How long `chat` events are gathered into one. The server sends one for each part of Chat an action changed (a message across owners is a `dm` and a
 * `public` one), in the same moment, and each makes the page read the overview, the open thread and more. The page ignores the scope and reads for all
 * of them, so it reads once for the burst, a frame after the first event at most (#1296).
 */
export const CHAT_FRAME_MS = 16;

export interface FleetSource {
  addEventListener(type: string, listener: (ev: MessageEvent) => void): void;
  close(): void;
  onerror: ((ev: Event) => void) | null;
  readonly readyState: number;
}

export interface UseFleetOptions {
  base?: string;
  /** Opens the stream; tests pass a fake. */
  open?: (url: string) => FleetSource;
  fetchState?: (url: string) => Promise<StateBody>;
}

const CLOSED = 2;

async function defaultFetchState(url: string): Promise<StateBody> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as StateBody;
}

/** The console's one stream, held above the route switch (Console.tsx): every page reads it and none opens its own (#1547). */
export const SharedFleet = createContext<FleetState | null>(null);

/** The console's stream, or one of this component's own where it is drawn without the console (a test of one page). */
export function useSharedFleet(opts?: UseFleetOptions): FleetState {
  const shared = useContext(SharedFleet);
  const own = useFleet(opts, shared === null);
  return shared ?? own;
}

/** `on` false opens nothing. */
export function useFleet(opts: UseFleetOptions = {}, on = true): FleetState {
  const [state, dispatch] = useReducer(fleetReducer, initialState);
  const base = opts.base ?? "/api/fleet";

  useEffect(() => {
    if (!on) return;
    const open = opts.open ?? ((url: string) => new EventSource(url) as unknown as FleetSource);
    const fetchState = opts.fetchState ?? defaultFetchState;
    let source: FleetSource | null = null;
    let stopped = false;
    let last = Date.now();
    let reconnect: ReturnType<typeof setTimeout> | null = null;
    let chat: ReturnType<typeof setTimeout> | null = null;
    const dropChat = () => {
      if (chat) clearTimeout(chat);
      chat = null;
    };

    const parse = <T,>(ev: MessageEvent): T | null => {
      try {
        return JSON.parse(String(ev.data)) as T;
      } catch {
        return null;
      }
    };
    const scheduleReconnect = () => {
      if (stopped || reconnect) return;
      reconnect = setTimeout(() => {
        reconnect = null;
        connect();
      }, RECONNECT_MS);
    };
    const connect = () => {
      if (stopped) return;
      source?.close();
      last = Date.now();
      const s = open(`${base}/stream`);
      source = s;
      const on = <T,>(type: string, fn: (data: T) => void) =>
        s.addEventListener(type, (ev: MessageEvent) => {
          const data = parse<T>(ev);
          last = Date.now();
          if (data !== null) fn(data);
        });
      // A snapshot counts as a chat event itself, so one that follows a held chat event is the only count.
      on<StateBody>("snapshot", (body) => {
        dropChat();
        dispatch({ type: "snapshot", body });
      });
      on<SessionView>("session", (view) => dispatch({ type: "session", view }));
      on<ActivityView>("activity", (event) => dispatch({ type: "activity", event }));
      on<{ sessionId: string; reason: RemovedReason }>("removed", (d) => dispatch({ type: "removed", sessionId: d.sessionId, reason: d.reason, at: Date.now() }));
      on<WallSettingsView>("wall", (wall) => dispatch({ type: "wall", wall }));
      on<{ scope?: string }>("chat", (d) => {
        // An Admin's read of a group channel is read again at once, on its own counter: the member's row tag and notice follow it (#1433).
        if (d.scope === "group") dispatch({ type: "accessNotices" });
        // A hidden tab's timers are held back for a second or more, so a hidden page counts the event at once, as it always did.
        if (document.visibilityState === "hidden") {
          dropChat();
          dispatch({ type: "chat" });
        } else {
          chat ??= setTimeout(() => {
            chat = null;
            dispatch({ type: "chat" });
          }, CHAT_FRAME_MS);
        }
      });
      on<unknown>("reads", () => dispatch({ type: "reads" }));
      on<unknown>("replay", () => dispatch({ type: "replay" }));
      on<unknown>("brain-access", () => dispatch({ type: "brainAccess" }));
      on<unknown>("brain", () => dispatch({ type: "brain" }));
      on<unknown>("credentials", () => dispatch({ type: "credentials" }));
      on<unknown>("group-notices", () => dispatch({ type: "groupNotices" }));
      on<unknown>("access-notices", () => dispatch({ type: "accessNotices" }));
      on<{ serverTime: number; kpis: Kpis }>("tick", (d) => dispatch({ type: "tick", serverTime: d.serverTime, kpis: d.kpis }));
      s.onerror = () => {
        if (stopped || source !== s) return;
        dispatch({ type: "disconnected", at: Date.now() });
        // A refused or proxied error closes the stream for good; reopen it ourselves.
        if (s.readyState === CLOSED) scheduleReconnect();
      };
    };

    fetchState(`${base}/state`)
      .then((body) => {
        if (!stopped) dispatch({ type: "snapshot", body });
      })
      .catch((err: Error) => {
        if (!stopped) dispatch({ type: "error", message: err.message });
      });
    connect();

    const watchdog = setInterval(() => {
      if (Date.now() - last > SILENCE_MS) {
        dispatch({ type: "disconnected", at: Date.now() });
        source?.close();
        source = null;
        last = Date.now();
        scheduleReconnect();
      }
    }, 1000);

    return () => {
      stopped = true;
      clearInterval(watchdog);
      dropChat();
      if (reconnect) clearTimeout(reconnect);
      source?.close();
    };
    // The connection is opened once per mount; options are read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, on]);

  // Removed sessions play their leave animation, then go.
  useEffect(() => {
    const timers = Object.entries(state.leaving).map(([id, at]) =>
      setTimeout(() => dispatch({ type: "purge", sessionId: id }), Math.max(0, LEAVE_MS - (Date.now() - at))),
    );
    return () => timers.forEach(clearTimeout);
  }, [state.leaving]);

  return state;
}

/** Remove on a heartbeat-lost card: the server drops it from the live set and tells every open tab. */
export async function removeSession(id: string, base = "/api/fleet"): Promise<void> {
  const res = await fetch(`${base}/sessions/${encodeURIComponent(id)}/drop`, { method: "POST" });
  // 404 and 409 mean it already left or is reporting again: the stream shows the truth, nothing to report.
  if (!res.ok && res.status !== 404 && res.status !== 409) throw new Error(`HTTP ${res.status}`);
}

/** Closing a wall notice turns it off for everyone; it takes no token, like Remove. */
export async function closeNotice(id: string, base = "/api/fleet"): Promise<void> {
  const res = await fetch(`${base}/notices/${encodeURIComponent(id)}/close`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** Closing the update notice hides the release it names for everyone; a still newer release shows it again (#499). */
export async function closeUpdateNotice(version: string, base = "/api/fleet"): Promise<void> {
  const res = await fetch(`${base}/update-notice/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/** The Show them / Hide them link on the background-sessions note changes the same setting as Admin > Settings. */
export async function setShowBackgroundSessions(show: boolean, base = "/api/fleet"): Promise<void> {
  const res = await fetch(`${base}/wall/background-sessions`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ show }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}
