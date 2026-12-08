import type { CornerNotice } from "./noticeStore";

/**
 * The notice for a Direct Message concluded because an agent ended (#1283). Each conclusion is its own notice (`concluded:<id>`), and its X dismisses only that one,
 * as the update notice's X hides one release; the on/off switch for the kind is `concluded-direct-messages` in Admin > Settings.
 */
export const CONCLUDED_NOTICE_ID = "concluded-direct-messages";

/** How long the confirmation after a closed notice stays on screen, unless the pointer or focus is on it. */
const CLOSED_MS = 9000;

/** Which notice was closed: `until` is the release an update notice hid, `once` a concluded Direct Message. */
export interface ClosedNotice {
  name: string;
  until?: string;
  once?: boolean;
}

/**
 * The confirmation after a notice is closed: which notice, and the link to Admin > Settings. It has its own X. A notice that
 * only hides one release (the update notice) passes `until`, the release it hid, and says it comes back for a newer one.
 */
export function closedNotice(c: ClosedNotice, onDismiss: () => void): CornerNotice {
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
    // It answers what the person just did, so the popup shows it at once.
    reply: true,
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
