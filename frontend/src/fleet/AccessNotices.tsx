// The notices of a change to who can read a project, the join, read and leave alert, and an Admin's read of a group channel (#1433, SPEC 13.13,
// mockup/podium-memory-notices.html views 3, 4 and 7), in the one lower-right notice (#1506, #1547). The server decides who is owed what and words it; this reads it again each time the stream's
// `access-notices` counter moves (never on a timer for a change) and hands each to the corner, so it shows on any page. Every sentence is a text node: a name is never trusted as markup.
// - An access notice has an X that hides it in this browser only; a removal from a group with a channel is one notice, and its X also acknowledges the group notice it stands for.
// - The alert is Critical with its "stays" line, has no Acknowledge, and its X only puts the card away: it goes by itself when the server stops sending it (30 days).
// - An Admin's read of a project's memory log or of a session shown its memories (`projectReads` of the same feed) is told the same two ways: live, then ended.
// - A group-channel read that is live is Critical, its X only puts the card away, and it goes at the moment its read lapses. A read that ended is Info, and its X tells the server it was seen.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCornerNotices, type CornerNotice, type Severity } from "./components/noticeStore";
import type { AccessAlertView, AccessNoticeView, AccessNoticesApi, GroupChannelReadEnded, GroupChannelReadLive, ProjectReadView } from "./respondApi";
import { useDismissed } from "./sessionReads";

const SEVERITY: Record<AccessNoticeView["severity"], Severity> = { info: "info", warning: "warn", critical: "crit" };

/** How long after an Admin stops reading the live notice clears: the server's window, said as the mockup words it. */
export const CLEARS = "The notice clears about 30 seconds after";

/** A read that only showed a name through a link (#1850). It is never joined with a full read, which would say more or less than happened. */
const NAME_SEEN = " saw the name of ";
export const isNameSeen = (text: string): boolean => {
  const seen = text.indexOf(NAME_SEEN);
  const is = text.indexOf(" is ");
  return seen >= 0 && (is < 0 || seen < is);
};

/** One read of a thing (a channel or a project) by one Admin, as the server words it: "Dana (an Admin) is reading …". */
interface LiveRead {
  admin: string;
  text: string;
  since: number;
}

/**
 * The reads of one thing at once, as one: "Dana (an Admin) and Priya (an Admin) are reading …" and "the last stops" for two or more, the server's sentence and "Dana stops" for one. The Admins'
 * labels and the rest of the sentence are the server's own words, cut at the first " is " (or " saw the name of ", #1850); a sentence that has neither is left as the server said it.
 */
export function combineReads(reads: readonly { admin: string; text: string }[]): { text: string; stops: string } {
  const seen = new Set<string>();
  const each = reads.filter((r) => !seen.has(r.admin) && seen.add(r.admin));
  const first = each[0]!;
  const at = isNameSeen(first.text) ? NAME_SEEN : " is ";
  const cut = first.text.indexOf(at);
  if (each.length < 2 || cut < 0) return { text: first.text, stops: each.length < 2 ? `${readerName(first.admin)} stops` : "the last stops" };
  const labels = each.map((r) => r.text.slice(0, Math.max(0, r.text.indexOf(at))) || r.admin);
  const names = labels.length === 2 ? labels.join(" and ") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return { text: at === NAME_SEEN ? `${names}${first.text.slice(cut)}` : `${names} are${first.text.slice(cut + at.length - 1)}`, stops: "the last stops" };
}

/** Groups live reads by what they read, newest read first as given, each with the words for all its readers and when the first began. */
export function liveGroups<T extends LiveRead>(reads: readonly T[], keyOf: (r: T) => string): { reads: T[]; text: string; stops: string; since: number }[] {
  const by = new Map<string, T[]>();
  for (const r of reads) {
    const key = `${isNameSeen(r.text) ? "seen" : "read"}|${keyOf(r)}`;
    by.set(key, [...(by.get(key) ?? []), r]);
  }
  return [...by.values()].map((rs) => ({ reads: rs, ...combineReads(rs), since: Math.min(...rs.map((r) => r.since)) }));
}

/** The reader's name for the "stops" sentence: the admin secret has none. */
const readerName = (admin: string): string => (admin.toLowerCase() === "admin" ? "the Admin" : admin);

interface Held {
  notices: AccessNoticeView[];
  alerts: AccessAlertView[];
  live: GroupChannelReadLive[];
  ended: GroupChannelReadEnded[];
  projectLive: ProjectReadView[];
  projectEnded: ProjectReadView[];
  /** The server's clock minus this browser's, at the read: a deadline from the server is compared on the server's clock. */
  skew: number;
}

const NOTHING: Held = { notices: [], alerts: [], live: [], ended: [], projectLive: [], projectEnded: [], skew: 0 };

/** What the person is owed and what Admins are reading now, read again whenever `rev` moves, and a way to re-read when a deadline passes. */
function useOwed(api: AccessNoticesApi, on: boolean, rev: number) {
  const [held, setHeld] = useState<Held>(NOTHING);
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
    // The two reads are apart, so a failure of one leaves the other's notices up. A failed read is not a notice; the next signal reads again.
    // `allSettled` never rejects, so nothing is left unhandled: the result is the whole of what is done with the two reads.
    void Promise.allSettled([api.read(), api.channelReads()]).then(([a, c]) => {
      if (!current || !alive.current) return;
      setHeld((h) => ({
        notices: a.status === "fulfilled" ? a.value.notices ?? [] : h.notices,
        alerts: a.status === "fulfilled" ? a.value.alerts ?? [] : h.alerts,
        live: c.status === "fulfilled" ? c.value.live ?? [] : h.live,
        ended: c.status === "fulfilled" ? c.value.ended ?? [] : h.ended,
        projectLive: a.status === "fulfilled" ? a.value.projectReads?.live ?? [] : h.projectLive,
        projectEnded: a.status === "fulfilled" ? a.value.projectReads?.ended ?? [] : h.projectEnded,
        skew: a.status === "fulfilled" ? a.value.serverTime - Date.now() : c.status === "fulfilled" ? c.value.serverTime - Date.now() : h.skew,
      }));
    });
    return () => {
      current = false;
    };
  }, [api, on, rev, again]);
  return { held, reread: useCallback(() => setAgain((n) => n + 1), []) };
}

/** The longest one wait is: a timer takes at most 2^31 ms, and an alert is shown for 30 days, so a far deadline is waited for in hours. */
const LONGEST_WAIT_MS = 3_600_000;

/**
 * The server's time as of the last deadline that passed: it moves once when each deadline passes, so a notice leaves at the moment its window ends and not at the next signal. A far deadline
 * is waited for in steps (`LONGEST_WAIT_MS`), and `onPass` is called only once a deadline has really passed.
 */
export function useClockAt(deadlines: readonly number[], skew: number, onPass: () => void): number {
  const [now, setNow] = useState(() => Date.now() + skew);
  const [step, setStep] = useState(0);
  const pass = useRef(onPass);
  pass.current = onPass;
  // The next deadline is the first one after `now`, the state the timer moves, and not after the clock at this draw: a draw that comes after a deadline but before its late timer ran
  // would otherwise drop that deadline, the effect's cleanup would clear the timer, and nothing would set another, so the notice stayed (#1578).
  const next = deadlines.reduce<number | null>((m, d) => (d > now && (m === null || d < m) ? d : m), null);
  useEffect(() => {
    if (next === null) return;
    const t = setTimeout(() => {
      const at = Date.now() + skew;
      setNow(at);
      if (at >= next) pass.current();
      else setStep((s) => s + 1);
    }, Math.min(LONGEST_WAIT_MS, Math.max(0, next - (Date.now() + skew)) + 5));
    return () => clearTimeout(t);
  }, [next, skew, step]);
  // A read that brings a new offset or new deadlines is read on the server's clock at once.
  useEffect(() => setNow(Date.now() + skew), [skew, deadlines]);
  return now;
}

const readKey = (r: { groupId: number; admin: string; startedAt: number }): string => `group-read|${r.groupId}|${r.admin}|${r.startedAt}`;

/** Renders nothing itself: it raises the notices to the corner. Mount it once, on every page. */
export function AccessNotices({ api, on, rev }: { api: AccessNoticesApi; on: boolean; rev: number }) {
  const { held, reread } = useOwed(api, on, rev);
  const dismissed = useDismissed();
  const deadlines = useMemo(() => [...held.live.map((r) => r.until), ...held.projectLive.map((r) => r.until), ...held.alerts.map((a) => a.until)], [held.live, held.projectLive, held.alerts]);
  const now = useClockAt(deadlines, held.skew, reread);

  const items = useMemo((): CornerNotice[] => {
    const out: CornerNotice[] = [];
    for (const n of held.notices) {
      if (dismissed.has(`access|${n.id}`)) continue;
      out.push({
        id: `access|${n.id}`,
        at: n.at,
        severity: SEVERITY[n.severity],
        name: n.text,
        testId: "access-notice",
        body: n.text,
        onClose: () => {
          // This browser hides every notice it stands for; the group notice of a removal from a channel's group is closed for the person with it.
          for (const id of n.ids) dismissed.dismiss(`access|${id}`);
          dismissed.dismiss(`access|${n.id}`);
          if (n.acknowledge !== null) void api.acknowledge(n.acknowledge).catch(() => undefined);
        },
      });
    }
    for (const a of held.alerts) {
      if (a.until <= now) continue;
      out.push({ id: `access-alert|${a.id}`, at: a.at, severity: "crit", name: a.text, testId: "access-alert", stays: a.stays, body: (
        <>
          <b>{a.head}</b> {a.rest}
        </>
      ) });
    }
    // Admins who read the same channel at once are one notice (mockup, Lots): the server words each Admin's read, and the sentence for them all is made here from those words.
    for (const g of liveGroups(held.live.filter((r) => r.until > now), (r) => String(r.groupId))) {
      const first = g.reads[0]!;
      out.push({
        id: `group-read|${first.groupId}`,
        at: g.since,
        severity: "crit",
        name: g.text,
        testId: "group-read-live",
        stays: "It stays in the list while the read is live.",
        actions: <a href="#/chat">Open the channel</a>,
        body: (
          <>
            <b>{g.text}</b> Everyone in it is told while an Admin reads. {CLEARS} {g.stops}.
          </>
        ),
      });
    }
    for (const r of held.ended) {
      const key = readKey(r);
      if (dismissed.has(key) || held.live.some((l) => l.groupId === r.groupId && l.admin === r.admin && l.until > now)) continue;
      out.push({
        id: key,
        at: r.endedAt,
        severity: "info",
        name: r.text,
        testId: "group-read-ended",
        actions: <a href="#/chat">Open the channel</a>,
        body: r.text,
        onClose: () => {
          dismissed.dismiss(key);
          void api.seen({ groupId: r.groupId, admin: r.admin, startedAt: r.startedAt }).then(reread, () => undefined);
        },
      });
    }
    for (const g of liveGroups(held.projectLive.filter((r) => r.until > now).map((r) => ({ ...r, since: r.startedAt })), (r) => r.thread)) {
      out.push({
        id: `project-read|${g.reads[0]!.thread}`,
        at: g.since,
        severity: "crit",
        name: g.text,
        testId: "project-read-live",
        stays: "It stays in the list while the read is live.",
        body: (
          <>
            <b>{g.text}</b> {CLEARS} {g.stops}.
          </>
        ),
      });
    }
    for (const r of held.projectEnded) {
      const key = `project-read|${r.thread}|${r.admin}|${r.startedAt}`;
      if (dismissed.has(key) || held.projectLive.some((l) => l.thread === r.thread && l.admin === r.admin && l.until > now)) continue;
      out.push({
        id: key,
        at: r.endedAt,
        severity: "info",
        name: r.text,
        testId: "project-read-ended",
        body: r.text,
        onClose: () => {
          dismissed.dismiss(key);
          void api.projectSeen({ thread: r.thread, admin: r.admin, startedAt: r.startedAt }).then(reread, () => undefined);
        },
      });
    }
    return out;
  }, [held, dismissed, now, api, reread]);
  useCornerNotices(items);
  return null;
}
