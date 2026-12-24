import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useRefusedReporters } from "./useRefusedReporters";
import { RespondError, type PeersApi } from "./respondApi";
import type { RefusedRead } from "./peers";

const READ: RefusedRead = { refused: [{ source: "10.0.0.9", machineName: "office-pc", reason: "token over plain HTTP", firstAt: 1, lastAt: 2, count: 3 }], retainDays: 30, serverTime: 5 };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useRefusedReporters (#684)", () => {
  it("reads the refused reporters when on, and nothing while off", async () => {
    const refused = vi.fn(async () => READ);
    const api = { refused } as unknown as PeersApi;
    const { result, rerender } = renderHook(({ on }) => useRefusedReporters(api, on), { initialProps: { on: false } });
    await act(async () => {});
    expect(refused).not.toHaveBeenCalled();
    expect(result.current.data).toBeNull();
    rerender({ on: true });
    await act(async () => {});
    expect(result.current.data).toEqual(READ);
    rerender({ on: false });
    expect(result.current.data).toBeNull();
  });

  it("asks again on an interval while the page is open", async () => {
    vi.useFakeTimers();
    const refused = vi.fn(async () => READ);
    const api = { refused } as unknown as PeersApi;
    renderHook(() => useRefusedReporters(api, true));
    await act(async () => {});
    expect(refused).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(refused).toHaveBeenCalledTimes(2);
  });

  it("keeps the last list and says why when a read fails, then clears the error on the next good one", async () => {
    const refused = vi.fn<() => Promise<RefusedRead>>().mockResolvedValueOnce(READ).mockRejectedValueOnce(new RespondError(500, { error: "disk full" })).mockResolvedValue(READ);
    const api = { refused } as unknown as PeersApi;
    const { result } = renderHook(() => useRefusedReporters(api, true));
    await act(async () => {});
    await act(async () => void (await result.current.reload()));
    expect(result.current.loadError).toEqual({ status: 500, text: "disk full" });
    expect(result.current.data).toEqual(READ);
    await act(async () => void (await result.current.reload()));
    expect(result.current.loadError).toBeNull();
  });
});
