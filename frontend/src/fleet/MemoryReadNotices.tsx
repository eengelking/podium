// What Admins do to a person's own memories, told to that person in the one lower-right notice (#1403, SPEC 13.3 and 13.13, PROJECT.md "An Admin Never Reads in Silence", mockup/podium-memory-notices.html). There is no
// switch that turns it off. The server decides who is owed what and words it; this reads it again each time the stream's `access-notices` counter moves (never on a timer for a change) and hands each to the corner,
// so it shows on any page. Every sentence is a text node: a name is never trusted as markup.
// - An Admin reading the person's memories now is Critical, its X only puts the card away, and it goes at the moment its read lapses (about 30 seconds after the Admin stops). Admins reading at once are one notice.
// - A read that ended is Info, and its X tells the server it was seen.
// - A delete or a purge of one of the person's memories is Critical until the person closes it with its X: a purge cannot be undone.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CLEARS, isNameSeen, liveGroups, useClockAt } from "./AccessNotices";
import { useCornerNotices, type CornerNotice } from "./components/noticeStore";
import { hashOf } from "./memoriesView";
import type { MemoryActNotice, MemoryNoticesApi, MemoryNoticesRead, MemoryReadNotice } from "./respondApi";
import { useDismissed } from "./sessionReads";

const NOTHING: MemoryNoticesRead = { ok: true, serverTime: 0, live: [], ended: [], acts: [] };

/** What the person is owed now, read again whenever `rev` moves, and a way to read again when a deadline passes. The server's clock minus this browser's comes with it. */
function useOwed(api: MemoryNoticesApi, on: boolean, rev: number) {
  const [held, setHeld] = useState<MemoryNoticesRead>(NOTHING);
  const [skew, setSkew] = useState(0);
  const [again, setAgain] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!on) {
      setHeld(NOTHING);
      return;
    }
    let current = true;
    // A failed read is not a notice: what is held stays up, and the next signal reads again.
    api.read().then(
      (r) => {
        if (!current || !alive.current) return;
        setHeld({ ...r, live: r.live ?? [], ended: r.ended ?? [], acts: r.acts ?? [] });
        setSkew(r.serverTime - Date.now());
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, on, rev, again]);
  return { held, skew, reread: useCallback(() => setAgain((n) => n + 1), []) };
}

const readKey = (r: { thread: string; admin: string; startedAt: number }): string => `memory-read|${r.thread}|${r.admin}|${r.startedAt}`;
const actKey = (a: MemoryActNotice): string => `memory-act|${a.thread}|${a.admin}|${a.at}`;

/** Renders nothing itself: it raises the notices to the corner. Mount it once, on every page. */
export function MemoryReadNotices({ api, on, rev }: { api: MemoryNoticesApi; on: boolean; rev: number }) {
  const { held, skew, reread } = useOwed(api, on, rev);
  const dismissed = useDismissed();
  const deadlines = useMemo(() => held.live.map((r) => r.until), [held.live]);
  const now = useClockAt(deadlines, skew, reread);

  const items = useMemo((): CornerNotice[] => {
    const out: CornerNotice[] = [];
    const shut = (r: { thread: string; admin: string; startedAt: number }, key: string) => () => {
      dismissed.dismiss(key);
      void api.seen(r).then(reread, () => undefined);
    };
    const live = held.live.filter((r) => r.until > now).map((r: MemoryReadNotice) => ({ ...r, since: r.startedAt }));
    for (const g of liveGroups(live, () => "memories")) {
      out.push({
        id: isNameSeen(g.text) ? "memory-read|seen" : "memory-read|live",
        at: g.since,
        severity: "crit",
        name: g.text,
        testId: "memory-read-live",
        stays: "It stays in the list while the read is live.",
        actions: <a href={hashOf({ view: "overview" })}>Open My memories</a>,
        body: (
          <>
            <b>{g.text}</b> {CLEARS} {g.stops}.
          </>
        ),
      });
    }
    for (const r of held.ended) {
      const key = readKey(r);
      if (dismissed.has(key) || held.live.some((l) => l.thread === r.thread && l.admin === r.admin && l.until > now)) continue;
      out.push({ id: key, at: r.endedAt, severity: "info", name: r.text, testId: "memory-read-ended", body: r.text, onClose: shut({ thread: r.thread, admin: r.admin, startedAt: r.startedAt }, key) });
    }
    for (const a of held.acts) {
      const key = actKey(a);
      if (dismissed.has(key)) continue;
      out.push({
        id: key,
        at: a.at,
        severity: "crit",
        name: a.text,
        testId: "memory-act",
        actions: a.kind === "memory_deleted" ? <a href={hashOf({ view: "trash" })}>Open Recently deleted</a> : undefined,
        body: a.text,
        onClose: shut({ thread: a.thread, admin: a.admin, startedAt: a.at }, key),
      });
    }
    return out;
  }, [held, dismissed, now, api, reread]);
  useCornerNotices(items);
  return null;
}
