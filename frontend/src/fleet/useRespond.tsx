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

/** A part of a page that shows nothing about responding, as if it were outside the provider: History's and Admin's own content. */
export function WithoutRespond({ children }: { children: ReactNode }) {
  return <Ctx.Provider value={null}>{children}</Ctx.Provider>;
}

/**
 * How often the page checks the sign-in is still there, so an ended one is noticed before the next answer. A test server sends a shorter one on /me (`checkMs`,
 * behind PODIUM_TEST_TIMINGS=1, #1623); a real server sends none.
 */
export const SIGN_IN_CHECK_MS = 60_000;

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

  // Asked again when the Admin's flags flip, and once a minute (SIGN_IN_CHECK_MS).
  // With the Admin's flags off nobody can respond, so a provider inside a page does not ask. A person's sign-in to the console never depends on a
  // feature (#684): the server offers it whenever authentication is on, so the two page-level providers always ask (`askAlways`), to show Sign in
  // for My reporters (the machines Podium revoked) and an Admin's reads of the person's requests (#1389).
  const nothingOn = !props.flagsOn && !props.diffOn && !props.peersOn && !props.historyOn && !props.recordingOn && !props.myUsageOn;
  const asking = !nothingOn || props.askAlways === true;
  useEffect(() => {
    if (!asking) {
      setMe(null);
      return;
    }
    // A hidden tab asks nothing; showing it again re-runs this effect, which asks once, and the timer below starts again (#1054).
    if (!visible) return;
    void refresh();
  }, [refresh, visible, asking, props.flagsOn, props.diffOn, props.peersOn, props.historyOn, props.recordingOn, props.myUsageOn]);
  // The timer has an effect of its own, so an interval that /me changes restarts it without asking again.
  const checkMs = typeof me?.checkMs === "number" && me.checkMs > 0 ? me.checkMs : SIGN_IN_CHECK_MS;
  useEffect(() => {
    if (!asking || !visible) return;
    const t = setInterval(() => void refresh(), checkMs);
    return () => clearInterval(t);
  }, [refresh, visible, asking, checkMs]);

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
  const recordingOn = props.recordingOn === true;
  // With nothing on, a server that offers no sign-in is as if it was never asked.
  const shownMe = nothingOn && me?.enabled === false ? null : me;
  const value = useMemo<RespondContext>(() => ({ me: shownMe, flagsOn, diffOn, recordingOn, expired, signIn, signOut, refresh, openFor, open, close, api }), [shownMe, flagsOn, diffOn, recordingOn, expired, signIn, signOut, refresh, openFor, open, close, api]);
  return <Ctx.Provider value={value}>{props.children}</Ctx.Provider>;
}
