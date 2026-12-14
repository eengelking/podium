// The notices of a pin removed (#1036, mockup/podium-align-chat.html "Pin notices"), in the one lower-right corner (#1506), on the pattern of GroupNotices. The server decides who is owed one
// and holds each person's acknowledgement by id: one notice for each removal. A pin of yours that an Admin removed is a warning; one removed by someone else in a conversation you are in is
// information. The words are the server's, which never hold a message's text, and are drawn as text. Nothing here times out, and a read that fails draws nothing, because an error is never a
// notice. It reads again whenever the console's content-free `chat` signal moves, never on a timer.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChatApi, PinNoticeView } from "./chatData";
import { useCornerNotices, type CornerNotice } from "./components/noticeStore";

/** What the person is owed, and a way to acknowledge one. A notice being acknowledged is hidden until the read after it lands, so it does not flash back. */
function useOwedPins(api: ChatApi, on: boolean, rev: number) {
  const [rows, setRows] = useState<PinNoticeView[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    try {
      const r = await api.pinNotices();
      if (live.current) setRows(r.notices ?? []);
    } catch {
      // A failed read is not a notice; the next signal reads again.
    }
  }, [api]);
  useEffect(() => {
    if (!on) {
      setRows([]);
      return;
    }
    void load();
  }, [on, rev, load]);
  const acknowledge = useCallback(
    async (id: number) => {
      setHidden((h) => new Set(h).add(id));
      try {
        await api.acknowledgePinNotice(id);
      } catch {
        // Not recorded (a 404 is one already closed, which the read below drops): what is still owed comes back.
      }
      await load();
      if (live.current)
        setHidden((h) => {
          const next = new Set(h);
          next.delete(id);
          return next;
        });
    },
    [api, load],
  );
  return { rows: rows.filter((r) => !hidden.has(r.id)), acknowledge };
}

/** Renders nothing itself: it raises the notices to the corner. Mount it once, on every page, for a signed-in person. */
export function PinNotices({ api, on, rev }: { api: ChatApi; on: boolean; rev: number }) {
  const { rows, acknowledge } = useOwedPins(api, on, rev);
  const items = useMemo(
    (): CornerNotice[] =>
      rows.map((n) => ({
        id: `pin-notice|${n.id}`,
        at: n.at,
        severity: n.severity === "warning" ? "warn" : "info",
        name: n.text,
        testId: "pin-notice",
        body: n.text,
        onAck: () => void acknowledge(n.id),
      })),
    [rows, acknowledge],
  );
  useCornerNotices(items);
  return null;
}
