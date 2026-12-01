// Who is signed in to respond, and which session's modal is open (#206). One provider for the console: the cards, the
// orchestrator page, the Activity panel and the top bar all read it. The sign-in itself is an HttpOnly cookie; this
// only asks the server who it is (GET /respond/me) and never holds the token.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { respondApi, RespondError, type RespondApi } from "./respondApi";
import type { RespondMe } from "./types";
import { usePageVisible } from "./usePageVisible";

export type SignInResult = "ok" | "wrong" | "empty" | "locked";

export interface RespondContext {
  /** Null until the server has said, and when it can't be reached: then nothing about responding shows. */
  me: RespondMe | null;
  /** The Admin's respond and activity-feed flags, from the console's state. */
  flagsOn: boolean;
  /** The Admin's file-diff flag (#319). On its own it lets a person sign in, so the Files list can open a diff. */
  diffOn: boolean;
  /** The Admin's `session-recording` flag (#353). On its own it lets a person sign in, so Record, Open replay and Delete recording work. */
  recordingOn: boolean;
  /** Signing in is offered only to read kept Activity history (#432): the sign-in copy then says so. */
  historyOnly?: boolean;
  /** Signing in is offered only to choose, open and delete session recordings (#353): the sign-in copy then says so. */
  recordingOnly?: boolean;
  /** No feature offers a sign-in, so it is only for the records of an Admin reading the person's requests (#1389): the sign-in copy then says so. */
  readsOnly?: boolean;
  /** A sign-in ended while the page was open (12 idle hours, a restart, a new token): the next form says so once. */
  expired: boolean;
  signIn: (name: string, token: string) => Promise<SignInResult>;
  signOut: () => Promise<void>;
  /** Asks the server again: after a refusal that says the sign-in is gone. */
  refresh: () => Promise<void>;
  /** The session whose Respond modal is open, and opening or closing it. */
  openFor: string | null;
  open: (sessionId: string, opener?: HTMLElement | null) => void;
  close: () => void;
  api: RespondApi;
}

const Ctx = createContext<RespondContext | null>(null);

/** The console's respond state; null outside the provider (History, tests), where nothing about responding shows. */
export function useRespond(): RespondContext | null {
  return useContext(Ctx);
}

/** How often the page checks the sign-in is still there, so an ended one is noticed before the next answer. */
const CHECK_MS = 60_000;

export function RespondProvider(props: { children: ReactNode; api?: RespondApi; flagsOn: boolean; diffOn?: boolean; peersOn?: boolean; historyOn?: boolean; recordingOn?: boolean; myUsageOn?: boolean; askAlways?: boolean }) {
  const api = props.api ?? respondApi;
  const [me, setMe] = useState<RespondMe | null>(null);
  const [expired, setExpired] = useState(false);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const signedIn = useRef(false);
  const visible = usePageVisible();

  const refresh = useCallback(async () => {
    try {
      const m = await api.me();
      if (signedIn.current && !m.signedIn) setExpired(true);
      signedIn.current = m.signedIn;
      setMe(m);
    } catch {
      // The server is unreachable or predates responding: leave the last answer.
    }
  }, [api]);

  // Asked again when the Admin's flags flip, and once a minute.
  // With the Admin's flags off nobody can respond, so a provider inside a page does not ask. Orchestrator messaging (#415) also
  // lets a person sign in, for My reporters, even with responding off; so does kept Activity history (#432), to read it. The
  // server also offers it while it keeps a record of an Admin reading a person's requests (#1389), which no flag says, so the
  // two page-level providers always ask (`askAlways`).
  const nothingOn = !props.flagsOn && !props.diffOn && !props.peersOn && !props.historyOn && !props.recordingOn && !props.myUsageOn;
  useEffect(() => {
    if (nothingOn && !props.askAlways) {
      setMe(null);
      return;
    }
    // A hidden tab asks nothing; showing it again re-runs this effect, which asks once and starts the timer (#1054).
    if (!visible) return;
    void refresh();
    const t = setInterval(() => void refresh(), CHECK_MS);
    return () => clearInterval(t);
  }, [refresh, visible, nothingOn, props.askAlways, props.flagsOn, props.diffOn, props.peersOn, props.historyOn, props.recordingOn, props.myUsageOn]);

  const signIn = useCallback(
    async (name: string, token: string): Promise<SignInResult> => {
      if (!name.trim() || !token) return "empty";
      try {
        await api.signIn(name.trim(), token);
        setExpired(false);
        await refresh();
        return "ok";
      } catch (err) {
        if (err instanceof RespondError && err.status === 429) return "locked";
        if (err instanceof RespondError && err.status === 400) return "empty";
        return "wrong";
      }
    },
    [api, refresh],
  );

  const signOut = useCallback(async () => {
    try {
      await api.signOut();
    } finally {
      signedIn.current = false;
      setExpired(false);
      await refresh();
    }
  }, [api, refresh]);

  const open = useCallback((sessionId: string, from?: HTMLElement | null) => {
    opener.current = from ?? (document.activeElement as HTMLElement | null);
    setOpenFor(sessionId);
  }, []);
  const close = useCallback(() => {
    setOpenFor(null);
    opener.current?.focus();
  }, []);

  const flagsOn = props.flagsOn;
  const diffOn = props.diffOn === true;
  // True when the sign-in exists only to read kept Activity history: nothing to respond to, no diffs, no peers.
  const recordingOn = props.recordingOn === true;
  const historyOnly = props.historyOn === true && !flagsOn && !diffOn && props.peersOn !== true && !recordingOn;
  const recordingOnly = recordingOn && props.historyOn !== true && !flagsOn && !diffOn && props.peersOn !== true;
  // With nothing on, a server that offers no sign-in is as if it was never asked.
  const shownMe = nothingOn && me?.enabled === false ? null : me;
  const readsOnly = nothingOn && props.askAlways === true;
  const value = useMemo<RespondContext>(() => ({ me: shownMe, readsOnly, flagsOn, diffOn, recordingOn, historyOnly, recordingOnly, expired, signIn, signOut, refresh, openFor, open, close, api }), [shownMe, readsOnly, flagsOn, diffOn, recordingOn, historyOnly, recordingOnly, expired, signIn, signOut, refresh, openFor, open, close, api]);
  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>;
}
