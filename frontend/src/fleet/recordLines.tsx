// What a project's record says and how a page draws it (#1433, SPEC 13.13, mockup/podium-memory-notices.html views 4 and 5): the words of one line, the join, read and leave alert's line above the table
// (red with no X for 30 days, then a quiet line whose X hides it in this browser only) and the table's rows. Names, counts and times only, never the text of a memory. Every name is a text node.
import type { ReactNode } from "react";
import "./chat.css";
import { ChEye } from "./components/ChatIcons";
import { logWords, textOf, type LogWords } from "./logWords";
import type { LogRequest, ProjectRecordLine as Row } from "./respondApi";
import { useDismissed } from "./sessionReads";

/** One alert of a record, as both the project's record and Admin's record hold it. */
export interface AlertLine {
  /** The line's own number. */
  seq: number;
  t: number;
  head: string;
  rest: string;
  /** Whether it is still shown as an alert: 30 days from `t`. */
  active: boolean;
  /** Whose project, for Admin's record, which holds every project's. */
  project?: string;
  byName: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 26, 2:13 PM": local time, 12-hour, no zone, as the mockup's table draws a day. */
export function whenOf(t: number): string {
  const d = new Date(t);
  const h = d.getHours();
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

const GONE = "a person since deleted";

interface Words {
  who: string;
  what: string;
  /** A touch of a memory: `what` in parts, so that the memory's name can be a link. */
  log?: LogWords;
  outcome?: LineOutcome;
}

/** How a line of the record ends, which the Outcome column says (#1680, board 5b): a request's outcome, or that the memory changed. */
export type LineOutcome = "approved" | "rejected" | "stale" | "withdrawn" | "changed";

type MemoryLine = Extract<Row, { source: "memory" }>;
const KIND: Record<LogRequest["action"], string> = { add: "Add", update: "Update", remove: "Remove", link: "Link" };

/** What a request's outcome line says after the memory's name, in the board's words: what was asked, between which versions, who sent it and, rejected, why. */
function outcomeWords(q: LogRequest, noticed: boolean): string {
  const kind = KIND[q.action];
  const from = q.fromVersion === null ? "" : `from version ${q.fromVersion}`;
  const moved =
    q.outcome === "approved" && q.toVersion !== null
      ? [kind, from, `now version ${q.toVersion}`]
      : q.outcome === "stale" && q.toVersion !== null
        ? [kind, from, `memory at version ${q.toVersion}`]
        : [kind, from];
  const [head, first, ...rest] = moved.filter((x) => x !== "");
  // "Update from version 4, now version 5" and "Update from version 6, memory at version 7", but "Remove, from version 4" where nothing moved.
  const what = first === undefined ? head! : [`${head}${rest.length ? " " : ", "}${first}`, ...rest].join(", ");
  const why = q.outcome === "rejected" && q.reason ? ` Reason: ${q.reason}` : "";
  return `${what}. Sent by ${q.sender}.${noticed ? " Noticed when a maintainer opened it." : ""}${why}`;
}

/** One touch of a project memory: its words around the memory's name, who did it and how it ended. */
function touchWords(r: MemoryLine, project: string): Words {
  const who = r.personName ?? r.agentName ?? "An agent";
  if (r.act === "search") return { who, what: `Searched ${project}'s memories` };
  if (r.act === "session-load") return { who, what: `Was shown ${project}'s memories` };
  const q = r.request;
  if (q && q.outcome !== "sent") {
    const name = r.memoryName || "a memory";
    // The agent that decided or noticed is named beside the person it acted for.
    const by = r.personName && r.agentName ? `${r.personName}, by agent ${r.agentName}` : who;
    const log = { pre: "", name, post: `: ${outcomeWords(q, r.act === "out-of-date")}` };
    return { who: by, what: textOf(log), log, outcome: q.outcome };
  }
  const changed = r.act === "change";
  const plain = q ? { pre: `Asked to ${q.action === "update" ? "change" : q.action} `, name: r.memoryName || "a memory", post: "" } : logWords(r);
  const log = changed && r.version ? { ...plain, post: ` to version ${r.version}` } : plain;
  return { who, what: textOf(log), log, ...(changed ? { outcome: "changed" as const } : {}) };
}

/** Who did it and what happened, for one line, in the mockup's words. A line of a kind this page does not know is said plainly, never hidden. */
export function wordsOf(r: Row, project: string): Words {
  if (r.source === "alert") return { who: r.byName, what: r.head };
  if (r.source === "memory") return touchWords(r, project);
  const person = r.personName ?? GONE;
  const group = r.groupName === null ? "a group" : `the ${r.groupName} group`;
  if (r.source === "access") {
    const self = r.byId !== null && r.byId === r.personId;
    switch (r.kind) {
      case "group-assigned":
        return { who: r.byName, what: `Assigned ${group} to ${project}` };
      case "group-removed":
        return { who: r.byName, what: `Removed ${group} from ${project}` };
      case "maintainer-appointed":
        return { who: r.byName, what: `Appointed ${self ? "themselves" : person} a maintainer` };
      default:
        return { who: r.byName, what: `Removed ${self ? "themselves" : person} as a maintainer` };
    }
  }
  const self = r.byId !== null && r.byId === r.personId;
  switch (r.action) {
    case "person-added":
      return { who: r.byName, what: `Added ${self ? "themselves" : person} to ${group}` };
    case "person-removed":
      return { who: r.byName, what: self ? `Removed themselves from ${group}` : `Removed ${person} from ${group}` };
    case "person-created":
      return { who: r.byName, what: `Created ${person} in ${group}` };
    case "person-revoked":
      return { who: r.byName, what: `Revoked ${person}, who is in ${group}` };
    case "person-restored":
      return { who: r.byName, what: `Restored ${person}, who is in ${group}` };
    case "person-deleted":
      return { who: r.byName, what: `Deleted ${person}, who was in ${group}` };
    case "group-archived":
      return { who: r.byName, what: `Archived ${group}` };
    default:
      return { who: r.byName, what: `Unarchived ${group}` };
  }
}

const SHOWN = 3;

/** The alert's line above the table: red with no X while it is an alert, then quiet with an X that hides it in this browser only. The table keeps every line. */
export function AlertLines({ alerts, project }: { alerts: readonly AlertLine[]; project: (a: AlertLine) => string }): ReactNode {
  const dismissed = useDismissed();
  const key = (a: AlertLine) => `record-alert|${a.seq}|${a.t}`;
  const lines = alerts.filter((a) => a.active || !dismissed.has(key(a))).slice(0, SHOWN);
  if (!lines.length) return null;
  return (
    <div className="read-notes above" data-testid="record-alert-lines">
      {lines.map((a) => (
        <div key={key(a)} className={`ch-nav ro${a.active ? " crit" : ""}`} role="status" data-testid={a.active ? "record-alert-line" : "record-line"}>
          <ChEye />
          <span>
            {a.active ? <b>{a.head}</b> : a.head} {a.rest} {whenOf(a.t)}.
          </span>
          {!a.active && (
            <button type="button" className="x" aria-label={`Close notice: ${project(a)}`} onClick={() => dismissed.dismiss(key(a))}>
              <svg viewBox="0 0 12 12" aria-hidden="true">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
