// My reporters' data (#415): one read of GET /respond/peers, asked again on an interval while the page is visible, and the
// changes the page makes. The console holds it, so the top bar's "N waiting" and the page always agree. A change shows at
// once and is then read back from the server; a change that fails is taken out at once, leaving any newer change that is
// still saving, and the error says so.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RespondError, type PeersApi } from "./respondApi";
import { useResetForSignIn, useSignInTurnNow } from "./signInTurn";
import type { PeersRead } from "./peers";

/** How often the read is asked again: often on My reporters, rarely elsewhere, where only the count shows. */
const PAGE_MS = 10_000;
const BAR_MS = 30_000;

export interface MyPeers {
  data: PeersRead | null;
  /** Why the last read failed, in the server's words; null after a good one. */
  loadError: { status: number | null; text: string } | null;
  /** The server's clock minus the browser's at the last read: add it to the page's clock to count by the server's (#467). */
  skew: number;
  reload: () => Promise<void>;
  /**
   * Makes a change: `optimistic` shows it at once, `run` saves it, then the data is read again. Resolves with the reason
   * it failed, or null.
   */
  change: (run: () => Promise<unknown>, optimistic?: (d: PeersRead) => PeersRead) => Promise<string | null>;
}

/** A refusal in the server's words, or what happened when there was no answer. */
export function failReason(err: unknown): string {
  if (err instanceof RespondError) return err.message;
  return "the server did not answer";
}

/** `rev` is the console's content-free `chat` signal: when it moves the read is asked again, so a person's message to an agent shows at once (#1034). */
export function useMyPeers(api: PeersApi, on: boolean, fast: boolean, rev = 0): MyPeers {
  const [data, setData] = useState<PeersRead | null>(null);
  const [loadError, setLoadError] = useState<MyPeers["loadError"]>(null);
  const [skew, setSkew] = useState(0);
  // A read that started before a change must not undo it when it lands after.
  const gen = useRef(0);
  // What the server is known to have (the last read, plus changes it has saved since), and the changes still saving,
  // in the order they were made. The page shows the changes on top of what the server has, so a change that fails
  // takes only itself out, and a read that lands while a change saves does not hide it.
  const saved = useRef<PeersRead | null>(null);
  const saving = useRef(new Map<number, (d: PeersRead) => PeersRead>());
  const nextChange = useRef(0);
  const shown = useCallback((d: PeersRead | null) => d && [...saving.current.values()].reduce((acc, f) => f(acc), d), []);

  const reload = useCallback(async () => {
    const at = gen.current;
    try {
      const d = await api.read();
      if (gen.current !== at) return;
      saved.current = d;
      setData(shown(d));
      if (typeof d.serverTime === "number") setSkew(d.serverTime - Date.now());
      setLoadError(null);
    } catch (err) {
      if (gen.current !== at) return;
      setLoadError({ status: err instanceof RespondError ? err.status : null, text: failReason(err) });
    }
  }, [api, shown]);

  // Another sign-in, even with no signed-out answer between: nothing read or being saved for the one before is kept.
  const turn = useSignInTurnNow();
  useResetForSignIn(turn, () => {
    setData(null);
    setLoadError(null);
  });
  useLayoutEffect(() => {
    gen.current++;
    saved.current = null;
    saving.current.clear();
  }, [turn]);

  useEffect(() => {
    if (!on) {
      saved.current = null;
      saving.current.clear();
      setData(null);
      setLoadError(null);
      return;
    }
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, fast ? PAGE_MS : BAR_MS);
    return () => {
      clearInterval(t);
      // A read still in flight belongs to the sign-in that is going: it must not land under the next one, or after it.
      gen.current++;
    };
  }, [on, fast, reload, turn]);

  const seenRev = useRef(rev);
  useEffect(() => {
    if (seenRev.current === rev) return;
    seenRev.current = rev;
    if (on) void reload();
  }, [rev, on, reload]);

  const change = useCallback(
    async (run: () => Promise<unknown>, optimistic?: (d: PeersRead) => PeersRead) => {
      gen.current++;
      const id = nextChange.current++;
      if (optimistic && saved.current) {
        saving.current.set(id, optimistic);
        setData(shown(saved.current));
      }
      let failed: string | null = null;
      try {
        await run();
        // The server has it now: it stays shown whatever happens to a change still saving.
        const f = saving.current.get(id);
        if (f) {
          saving.current.delete(id);
          saved.current = f(saved.current!);
        }
      } catch (err) {
        failed = failReason(err);
        // Take out only this change, keeping newer ones still saving, so nothing it did shows as changed even if the
        // read below cannot reach the server either.
        saving.current.delete(id);
        setData(shown(saved.current));
      }
      gen.current++;
      await reload();
      return failed;
    },
    [reload, shown],
  );

  return { data, loadError, skew, reload, change };
}
