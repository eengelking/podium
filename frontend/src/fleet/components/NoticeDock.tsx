// The notifications area (#1547, mockup/podium-notification-center.html): under the middle of every page, where the legend was. It says how many notices wait and of
// which severity, and its line and its EdgeTab open and close the list (NoticeCorner draws the list). Pinned to the bottom of the window at 1040 px and below.
import { EdgeTab } from "./EdgeTab";
import { IconBell } from "./Icons";
import { SEVERITY_ICON } from "./NoticeCard";
import { setListOpen, useListOpen, useNotices, useStatusLine, type Severity } from "./noticeStore";

export const LIST_ID = "podium-notice-list";

const COUNTED: Record<Severity, (n: number) => string> = {
  crit: (n) => `${n} critical`,
  warn: (n) => `${n} ${n === 1 ? "warning" : "warnings"}`,
  info: (n) => `${n} info`,
};

export function NoticeDock() {
  const entries = useNotices();
  const open = useListOpen();
  const toggle = () => setListOpen(!open);
  return (
    <section className="cdock" aria-label="Notifications area" data-testid="notice-dock">
      <EdgeTab place="bottom" name={`${open ? "Hide" : "Show"} notifications`} points={open ? "down" : "up"} controls={LIST_ID} expanded={open} onToggle={toggle} />
      <button type="button" className="cbell" aria-haspopup="dialog" aria-expanded={open} aria-controls={LIST_ID} onClick={toggle} data-testid="notice-bell">
        <IconBell />
        {entries.length ? (
          <>
            <b>
              {entries.length} {entries.length === 1 ? "notice" : "notices"}
            </b>{" "}
            <span className="csevs">
              {(["crit", "warn", "info"] as const).map((s) => {
                const n = entries.filter((e) => e.severity === s).length;
                return n ? (
                  <span key={s} data-severity={s}>
                    {SEVERITY_ICON[s]()}
                    {COUNTED[s](n)}{" "}
                  </span>
                ) : null;
              })}
            </span>
          </>
        ) : (
          <span>No notices</span>
        )}
      </button>
    </section>
  );
}

/** The short status line for what a notice's control could not do, on a page that has no status line of its own. */
export function StatusLine() {
  const message = useStatusLine();
  return message ? (
    <div className="callout notice" role="status">
      <div>{message}</div>
    </div>
  ) : null;
}
