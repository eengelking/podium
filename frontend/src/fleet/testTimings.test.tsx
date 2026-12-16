// The page's own timers that a test server shortens (#1623, DECISIONS 50): an Admin's open read pings at half the server's live window, and the page checks the
// sign-in at the interval /me gives. A real server sends neither, and the page keeps its defaults: a ping every 15 seconds and a check once a minute.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { READ_PING_MS, useReadPingMs } from "./readPing";
import { useReadingPing } from "./sessionReads";
import { initialState, type FleetState } from "./store";
import { SharedFleet } from "./useFleet";
import { RespondProvider, SIGN_IN_CHECK_MS } from "./useRespond";
import type { RespondApi } from "./respondApi";
import type { RespondMe } from "./types";

const ME: RespondMe = { enabled: true, signedIn: true, name: "Root", id: 7, admin: true };

function fakeApi(me: RespondMe = ME) {
  return {
    me: vi.fn(async () => me),
    signIn: vi.fn(),
    signOut: vi.fn(),
    sessionReading: vi.fn(async () => ({ ok: true as const })),
  } as unknown as RespondApi & { me: ReturnType<typeof vi.fn>; sessionReading: ReturnType<typeof vi.fn> };
}

const withState = (state: FleetState, api = fakeApi()) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <SharedFleet.Provider value={state}>
        <RespondProvider api={api} flagsOn>
          {children}
        </RespondProvider>
      </SharedFleet.Provider>
    );
  };

const flush = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an Admin's open read pings at the server's interval", () => {
  it("every 15 seconds when the server gives none, outside the console too", () => {
    expect(READ_PING_MS).toBe(15_000);
    expect(renderHook(() => useReadPingMs()).result.current).toBe(15_000);
    expect(renderHook(() => useReadPingMs(), { wrapper: withState(initialState) }).result.current).toBe(15_000);
  });

  it("at the interval a test server gives in the snapshot's config", () => {
    const state = { ...initialState, config: { ...initialState.config, readPingMs: 7_500 } };
    expect(renderHook(() => useReadPingMs(), { wrapper: withState(state) }).result.current).toBe(7_500);
  });

  it("pings a session read that often, and moves to the new interval when the snapshot brings one", () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const api = fakeApi();
    let state: FleetState = initialState;
    const wrapper = ({ children }: { children: ReactNode }) => withState(state, api)({ children });
    const { rerender, unmount } = renderHook(() => useReadingPing("ask", "s1", undefined, true), { wrapper });
    vi.advanceTimersByTime(15_000);
    expect(api.sessionReading).toHaveBeenCalledTimes(1);
    state = { ...initialState, config: { ...initialState.config, readPingMs: 7_500 } };
    rerender();
    vi.advanceTimersByTime(15_000);
    expect(api.sessionReading).toHaveBeenCalledTimes(3);
    unmount();
  });
});

describe("the page checks the sign-in at the interval /me gives", () => {
  it("once a minute when /me gives none", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    expect(SIGN_IN_CHECK_MS).toBe(60_000);
    const api = fakeApi();
    renderHook(() => null, { wrapper: withState(initialState, api) });
    await flush();
    expect(api.me).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(59_000);
    expect(api.me).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(api.me).toHaveBeenCalledTimes(2);
  });

  it("at a test server's shorter interval once /me has given it", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const api = fakeApi({ ...ME, checkMs: 10_000 });
    renderHook(() => null, { wrapper: withState(initialState, api) });
    await flush();
    expect(api.me).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    await flush();
    expect(api.me).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10_000);
    await flush();
    expect(api.me).toHaveBeenCalledTimes(3);
  });
});
