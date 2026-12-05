import type { ReactNode } from "react";
import type { CornerNotice } from "./NoticeCorner";

/** The id of the update notice (#499). Closing it hides one release, not the notice, so it is closed through its own route. */
export const UPDATE_NOTICE_ID = "update-available";

/**
 * The notice for a Direct Message concluded because an agent ended (#1283). Each conclusion is its own notice (`concluded:<id>`), and its X dismisses only that one,
 * as the update notice's X hides one release; the on/off switch for the kind is `concluded-direct-messages` in Admin > Settings.
 */
export const CONCLUDED_NOTICE_ID = "concluded-direct-messages";
export const CONCLUDED_PREFIX = "concluded:";

/** How long the confirmation after a closed notice stays, unless the pointer or focus is on it. */
const CLOSED_MS = 9000;

/**
 * One informational wall notice. The wall builds them, and the lower-right corner draws them (#1506) with an X: closing one turns it off for everyone and the user is
 * told where to switch it back on (Admin > Settings). Errors and connection problems are not notices and never come through here. SPEC 8.1.
 */
export interface NoticeItem {
  id: string;
  name: string;
  body: ReactNode;
  /** A control after the text, such as Show them. */
  actions?: ReactNode;
}

/**
 * The confirmation after a notice is closed: which notice, and the link to Admin > Settings. It has its own X. A notice that
 * only hides one release (the update notice) passes `until`, the release it hid, and says it comes back for a newer one.
 */
export function closedNotice(c: { name: string; until?: string; once?: boolean }, onDismiss: () => void): CornerNotice {
  const { name, until, once } = c;
  return {
    // One id per closed notice, so closing a second one while the first confirmation shows starts a fresh notice and a fresh 9 seconds.
    id: `notice-closed:${name}:${until ?? ""}:${once ? "once" : ""}`,
    severity: "info",
    name: "Notice closed",
    closeLabel: "Close this message",
    onClose: onDismiss,
    autoHideMs: CLOSED_MS,
    onExpire: onDismiss,
    body: (
      <>
        <b>{until || once ? "Notice dismissed" : "Notice turned off"}</b>{" "}
        {once
          ? `“${name}” will show again the next time a direct message is concluded. You can turn it off in Admin > Settings.`
          : until
            ? `“${name}” will show again when a release newer than ${until} comes out. You can turn the release check off in Admin > Settings.`
            : `“${name}” will not show again. You can turn it back on or off in Admin > Settings.`}
      </>
    ),
    actions: <a href="#/admin/settings">Open Admin &gt; Settings</a>,
  };
}
