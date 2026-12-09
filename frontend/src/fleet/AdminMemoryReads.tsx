// An Admin's read of a project memory, or of a session that was shown project memory, told in the lower-right notice (#1433, SPEC 13.13, mockup/podium-memory-notices.html view 6). The feed it takes
// is typed here and not yet served: it is mounted once the server sends it, and it holds nothing but the Admin, the project or session, the time and the words, never a memory's text. A read that is
// live is Critical with the "stays" line and no X, and goes at `until`; one that ended is the notice's own severity (Info, a delete a Warning, a purge Critical) with an X that hides it in this browser only.
import { useMemo } from "react";
import { useCornerNotices, type CornerNotice, type Severity } from "./components/noticeStore";
import { useDismissed } from "./sessionReads";

/** One Admin read (or delete, or purge) of what the person or the project's maintainers are told of. */
export interface AdminMemoryReadView {
  /** The read's own id: what an X hides in this browser. */
  key: string;
  at: number;
  severity: "info" | "warning" | "critical";
  /** The read is going on now: it has no X and goes at `until`. */
  live: boolean;
  /** When a live read lapses unless the Admin reads on, in the server's time. */
  until: number | null;
  /** The sentence, naming the Admin, whose memory or project and what they did. For a live read this is the bold head. */
  text: string;
  /** For a live read, the plain sentences after the head. */
  rest: string | null;
}

const SEVERITY: Record<AdminMemoryReadView["severity"], Severity> = { info: "info", warning: "warn", critical: "crit" };

/** The line a notice nobody can dismiss carries while the read is live. */
const LIVE_STAYS = "It cannot be dismissed while the read is live.";

/** Renders nothing itself: it raises each read to the corner. `now` is the server's time, so a live read goes at its own deadline. */
export function AdminMemoryReadNotices({ reads, now }: { reads: readonly AdminMemoryReadView[]; now: number }) {
  const dismissed = useDismissed();
  const items = useMemo(
    (): CornerNotice[] =>
      reads.flatMap((r): CornerNotice[] => {
        if (r.live) {
          if (r.until !== null && r.until <= now) return [];
          return [
            {
              id: `admin-memory-read|${r.key}`,
              at: r.at,
              severity: "crit",
              name: r.text,
              testId: "admin-memory-read-live",
              stays: LIVE_STAYS,
              body: (
                <>
                  <b>{r.text}</b> {r.rest}
                </>
              ),
            },
          ];
        }
        if (dismissed.has(`admin-memory-read|${r.key}`)) return [];
        return [{ id: `admin-memory-read|${r.key}`, at: r.at, severity: SEVERITY[r.severity], name: r.text, testId: "admin-memory-read", body: r.text, onClose: () => dismissed.dismiss(`admin-memory-read|${r.key}`) }];
      }),
    [reads, now, dismissed],
  );
  useCornerNotices(items);
  return null;
}
