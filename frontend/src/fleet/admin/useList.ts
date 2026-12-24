import { useCallback, useEffect, useRef, useState } from "react";
import { AdminError, type AdminApi } from "./adminApi";

/**
 * Loads one server-paged list again whenever `path` changes, on `reload()`, and every `refreshMs` while mounted (the old data stays on screen). A 401 reports back so Admin can lock.
 * `refresh()` is `reload()` for a load no one asked for, a timer's: it does not count as Admin activity (#1389), and the `refreshMs` timer uses it.
 */
export function useList<T>(api: AdminApi, path: string | null, onLocked: () => void, refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState({ n: 0, background: false });
  // The last tick asked for: a load that a new `path` starts is the person's, whatever the tick before it was.
  const asked = useRef(0);
  const lock = useRef(onLocked);
  lock.current = onLocked;
  useEffect(() => {
    // A null path reads nothing: a page that needs this list only for some choice leaves it off.
    if (path === null) return;
    let live = true;
    const background = tick.n !== asked.current && tick.background;
    asked.current = tick.n;
    api<T>("GET", path, undefined, { background })
      .then((d) => {
        if (!live) return;
        setData(d);
        setError(null);
      })
      .catch((e: unknown) => {
        if (!live) return;
        if (e instanceof AdminError && e.status === 401) lock.current();
        else setError(e instanceof Error ? e.message : "could not load");
      });
    return () => {
      live = false;
    };
  }, [api, path, tick]);
  const reload = useCallback(() => setTick((t) => ({ n: t.n + 1, background: false })), []);
  const refresh = useCallback(() => setTick((t) => ({ n: t.n + 1, background: true })), []);
  useEffect(() => {
    if (!refreshMs) return;
    const id = setInterval(() => {
      if (document.visibilityState !== "hidden") refresh();
    }, refreshMs);
    return () => clearInterval(id);
  }, [refreshMs, refresh]);
  return { data, error, reload, refresh };
}

/** Reports a 401, which means Admin has locked, and says whether it was one. */
export function lockOn401(e: unknown, onLocked: () => void): boolean {
  const locked = e instanceof AdminError && e.status === 401;
  if (locked) onLocked();
  return locked;
}

/** The message to show for a failed change. */
export function failText(e: unknown): string {
  return e instanceof Error ? e.message : "that did not work";
}
