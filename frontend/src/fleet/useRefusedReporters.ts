// The person's reporters the server refused (#684): one read of GET /respond/peers/refused while My reporters is open, asked again
// on the page's own interval, as useMyPeers asks for the rest of the page. It does not need orchestrator messaging, since a
// refused reporter has none to turn on. The last good list stays shown when a read fails, and the error says so.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { RespondError, type PeersApi } from "./respondApi";
import { useResetForSignIn, useSignInTurnNow } from "./signInTurn";
import { failReason } from "./useMyPeers";
import type { RefusedRead } from "./peers";

const PAGE_MS = 10_000;

export interface RefusedReporters {
  data: RefusedRead | null;
  loadError: { status: number | null; text: string } | null;
  reload: () => Promise<void>;
}

export function useRefusedReporters(api: PeersApi, on: boolean): RefusedReporters {
  const [data, setData] = useState<RefusedRead | null>(null);
  const [loadError, setLoadError] = useState<RefusedReporters["loadError"]>(null);
  // A read that started before the sign-in went must not land under the next one.
  const gen = useRef(0);

  const reload = useCallback(async () => {
    const at = gen.current;
    try {
      const d = await api.refused();
      if (gen.current !== at) return;
      setData(d);
      setLoadError(null);
    } catch (err) {
      if (gen.current !== at) return;
      setLoadError({ status: err instanceof RespondError ? err.status : null, text: failReason(err) });
    }
  }, [api]);

  // Another sign-in, even with no signed-out answer between: the list read for the one before is dropped and a read still out does not land.
  const turn = useSignInTurnNow();
  useResetForSignIn(turn, () => {
    setData(null);
    setLoadError(null);
  });
  useLayoutEffect(() => {
    gen.current++;
  }, [turn]);

  useEffect(() => {
    if (!on) {
      setData(null);
      setLoadError(null);
      return;
    }
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void reload();
    }, PAGE_MS);
    return () => {
      clearInterval(t);
      gen.current++;
    };
  }, [on, reload, turn]);

  return { data, loadError, reload };
}
