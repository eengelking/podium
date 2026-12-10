// The notices of a change to a group's channel (#1488, DECISIONS 88 rule 9, mockup/podium-group-channels.html "Lower-right notice"). The server decides who is owed one and holds each person's
// acknowledgement by id; this reads what the signed-in person is owed and hands each to the one corner (#1506), so it shows on any page. A notice stays until it is dismissed: nothing here times
// out, and a read that fails draws nothing, because an error is never a notice. A member's notice has Acknowledge. The person who was removed can only close theirs, by the same route. Every name is a
// text node, so a name is never trusted as markup.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { adminWho } from "./chatData";
import { useCornerNotices, type CornerNotice } from "./components/noticeStore";
import type { GroupNoticesApi, GroupNoticeView } from "./respondApi";

const SEVERITY = { info: "info", warning: "warn", critical: "crit" } as const;

/** Who did it, as the notice says it: an Admin by name, the admin secret as "an Admin", and a change the server made as itself. */
function byOf(n: GroupNoticeView): string {
  if (n.byName === "Admin") return "an Admin";
  return n.byAdmin ? adminWho(n.byName) : n.byName;
}

/** A piece of a notice: plain text, or a name in bold. */
type Part = string | { b: string };

const ADMIN_SUFFIX = " (an Admin)";
/** The start of a sentence about who did it: a named Admin's name in bold and "(an Admin)" after it, else the words capitalised ("An Admin", "Podium"). */
function lead(by: string): Part[] {
  return by.endsWith(ADMIN_SUFFIX) ? [{ b: by.slice(0, -ADMIN_SUFFIX.length) }, ADMIN_SUFFIX] : [by.charAt(0).toUpperCase() + by.slice(1)];
}

/** "Dec 12": the day a request lapses, the way the server's reporter callout says it (UTC). */
const lapseDay = (t: number): string => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** What a notice says, in pieces, so the same words draw as text and name the X. */
function partsOf(n: GroupNoticeView): Part[] {
  const by = byOf(n);
  const g = { b: n.group };
  // A group of fewer than two people has no channel, and its notice does not speak of one (#1433).
  const chan = n.hasChannel !== false;
  if (n.kind === "removed") {
    if (n.action === "revoked") return [by.charAt(0).toUpperCase() + by.slice(1), " revoked your token, which removed you from ", g, chan ? ". You can no longer read its channel. What you wrote stays in it." : "."];
    return ["You were removed from ", g, " by ", by, chan ? ". You can no longer read its channel. What you wrote stays in it." : "."];
  }
  if (n.action === "archived") return ["The group ", g, " was archived by ", by, chan ? ". Its channel is archived with it." : "."];
  if (n.action === "unarchived") return ["The group ", g, " was unarchived by ", by, chan ? ". Its channel is back, with its messages and membership lines." : "."];
  const d = n.detail;
  if (n.action === "delete_requested") return [...lead(by), " asked to permanently delete ", g, `. Your answer is needed: ${d?.approved ?? 1} of ${d?.of ?? 1} Admins has approved. The request lapses on ${lapseDay(d?.expiresAt ?? n.at)}.`];
  if (n.action === "delete_approved") return [...lead(by), " approved deleting ", g, `. ${d?.approved ?? 0} of ${d?.of ?? 0} Admins have approved.`];
  if (n.action === "delete_refused") return [...lead(by), " refused to delete ", g, ". The request ended and nothing was deleted."];
  if (n.action === "delete_expired") return ["The request to delete ", g, " lapsed after 7 days with no answer. Nothing was deleted. An Admin can ask again."];
  if (n.action === "deleted") return [g, ` was permanently deleted. ${d && d.of > 1 ? `All ${d.of} Admins approved.` : "The only Admin approved."} Its messages, membership lines, acknowledgements and memberships are gone. Its id and its spend history stay.`];
  const p = n.personName ?? "A person since deleted";
  if (n.action === "added") return [{ b: p }, " was added to ", g, " by ", by, `. ${p} can read everything in the channel.`];
  if (n.action === "removed") return [{ b: p }, " was removed from ", g, " by ", by, `. What ${p} wrote stays.`];
  if (n.action === "revoked") return [{ b: p }, " was revoked by ", by, `, so ${p} is not a member of `, g, ` while it is revoked. What ${p} wrote stays.`];
  return [{ b: p }, " was restored by ", by, `, so ${p} is a member of `, g, " again and can read everything in it."];
}

/** What a notice says. Names are in bold and drawn as text. */
export function groupNoticeWords(n: GroupNoticeView): ReactNode {
  return partsOf(n).map((p, i) => (typeof p === "string" ? p : <b key={i}>{p.b}</b>));
}

/** The plain sentence, for the X's name ("Close notice: ..."). */
const plain = (n: GroupNoticeView): string => partsOf(n).map((p) => (typeof p === "string" ? p : p.b)).join("");

/** What the person is owed, read again each time the stream's `group-notices` counter moves (never on a timer), and a way to acknowledge one. A refused acknowledgement leaves the notice up. */
function useOwed(api: GroupNoticesApi, on: boolean, rev: number) {
  const [rows, setRows] = useState<GroupNoticeView[]>([]);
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
      const r = await api.read();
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
        await api.acknowledge(id);
      } catch {
        // Not recorded, so it is not cleared: it comes back and the person can try again.
      }
      // Read again first and only then show what is still owed, so a notice that was just acknowledged does not flash back in the corner while the read is on its way.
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

/** Renders nothing itself: it raises the notices to the corner. Mount it once, on every page. */
export function GroupNotices({ api, on, rev }: { api: GroupNoticesApi; on: boolean; rev: number }) {
  const { rows, acknowledge } = useOwed(api, on, rev);
  const items = useMemo(
    (): CornerNotice[] =>
      rows.map((n) => ({
        id: `group-notice|${n.id}`,
        at: n.at,
        severity: SEVERITY[n.severity],
        name: plain(n),
        testId: "group-notice",
        body: groupNoticeWords(n),
        // A request says where to answer it. Admin follows this hash to Archived channels.
        ...(n.link ? { actions: <a href="#/admin/archived-channels">Review the request</a> } : {}),
        ...(n.closeOnly ? { onClose: () => void acknowledge(n.id) } : { onAck: () => void acknowledge(n.id) }),
      })),
    [rows, acknowledge],
  );
  useCornerNotices(items);
  return null;
}
