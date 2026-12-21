// The notices of the project requests, flags and asks to maintain (#1404, SPEC 13.3 and 13.13, mockup/podium-align-project-requests.html sheets 2b, 5a, 6e and 7), in the one lower-right notice (#1506, #1547).
// The server decides who is owed what and words it, and holds each notice for 30 days; this reads it again each time the stream's `access-notices` counter moves (never on a timer) and hands each to the corner, so it
// shows on any page. The X hides a notice in this browser only (board Q11): it acknowledges nothing, and the notice of a request's outcome is closed for good when its sender opens the request. A notice whose link
// leads to something to decide is not hidden by its X (#1683): the X only puts the card away. A notice that the person is owed and has not closed stays. Every sentence is a text node: a name is never trusted as markup.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCornerNotices, type CornerNotice } from "./components/noticeStore";
import { hashOf } from "./memoriesView";
import type { ProjectNoticeView, RequestsApi } from "./respondApi";
import { useDismissed } from "./sessionReads";

/** Where a notice's link goes. An Admin's "Appoint a maintainer" goes to Admin > Memory projects, where the appointing is done; every other link is a page of My memories. */
function hrefOf(n: ProjectNoticeView): string | null {
  const l = n.link;
  if (!l) return null;
  if (n.kind === "ask-admin") return "#/admin/projects";
  if (l.page === "request") return hashOf({ view: "requests", id: l.projectId, ...(l.requestId ? { request: l.requestId } : {}) });
  if (l.page === "offer") return hashOf({ view: "inbox", ...(l.offerId ? { id: l.offerId } : {}) });
  if (l.page === "memory" && l.memoryId) return hashOf({ view: "memory", id: l.memoryId });
  return hashOf({ view: "project", id: l.projectId });
}

const keyOf = (n: ProjectNoticeView): string => `project-notice|${n.id}`;

/** The notices whose link leads to something the person must decide (#1683, Q23): a new request for a maintainer, an offer to the person, and an ask an Admin can appoint from. */
const DECIDE: ReadonlySet<string> = new Set(["request-new", "offer-new", "ask-admin"]);

/** What the person is owed, read again whenever `rev` moves. A failed read is not a notice: what is held stays up, and the next signal reads again. */
function useOwed(api: RequestsApi, on: boolean, rev: number): ProjectNoticeView[] {
  const [held, setHeld] = useState<ProjectNoticeView[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!on) {
      setHeld([]);
      return;
    }
    let current = true;
    api.notices().then(
      (r) => {
        if (current && alive.current) setHeld(r.notices ?? []);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [api, on, rev]);
  return held;
}

/** Renders nothing itself: it raises the notices to the corner. Mount it once, on every page. */
export function ProjectNotices({ api, on, rev }: { api: RequestsApi; on: boolean; rev: number }) {
  const held = useOwed(api, on, rev);
  const dismissed = useDismissed();
  const close = useCallback((n: ProjectNoticeView) => dismissed.dismiss(keyOf(n)), [dismissed]);
  const items = useMemo((): CornerNotice[] => {
    const out: CornerNotice[] = [];
    for (const n of held) {
      if (dismissed.has(keyOf(n))) continue;
      const href = hrefOf(n);
      out.push({
        id: keyOf(n),
        at: n.at,
        severity: n.severity === "warning" ? "warn" : "info",
        name: n.head.replace(/\.$/, ""),
        testId: "project-notice",
        body: (
          <>
            <b>{n.head}</b> {n.rest}
          </>
        ),
        actions: n.link && href ? <a href={href}>{n.link.label}</a> : undefined,
        ...(DECIDE.has(n.kind) ? { decide: true } : { onClose: () => close(n) }),
      });
    }
    return out;
  }, [held, dismissed, close]);
  useCornerNotices(items);
  return null;
}
