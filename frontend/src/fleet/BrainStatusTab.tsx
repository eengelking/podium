// The Status tab of a machine's Memories window (#1693, SPEC 13.8, mockup/podium-my-reporters-brain.html "statusTab"): whether the machine is connected, the offline copy and what waits in its outbox as it last reported them, and the status
// line its sessions show. It is the person's own reporter only, so no Admin reads it. Memory names and the status line are what a reporter sent, and are text nodes.
import { useState, type ReactNode } from "react";
import{ ago } from "./admin/ReportersTab";
import { Pager } from "./admin/Pager";
import { IconCheck, IconClock, IconOff, IconWarn, IconX } from "./components/Icons";
import { stampOf } from "./overviewModel";
import type { BrainOutboxKind, BrainReporter } from "./respondApi";
import "./myMemories.css";

/** The server's part of the brain read that times a reporter. */
export interface BrainClock {
  serverTime: number;
  indexing: boolean;
}

/** How long the reporter keeps an offline copy without contact: `COPY_TTL_MS` of plugin/core/brainOffline.ts, which the console's build cannot import. A test holds the two equal. */
export const COPY_TTL_MS = 3 * 86_400_000;

/** "Nov 25": the day of a stamp. */
export const dayOf = (t: number): string => stampOf(t).split(",")[0]!;

/** When an offline copy made at `at` stops being usable. */
export const copyEnds = (at: number): number => at + COPY_TTL_MS;

/**
 * A reporter that is reporting now is live, and one the reporters table calls Idle is idle: neither is warned about (#1693). One the table calls Silent, or Not since restart, is offline, and `expired` once its copy,
 * or without one the last contact, is three days old.
 */
export function contactOf(r: BrainReporter, serverTime: number): "live" | "idle" | "offline" | "expired" {
  if (r.state === "reporting") return "live";
  if (r.state === "idle") return "idle";
  return serverTime >= copyEnds(r.status?.copy?.at ?? r.lastSeenAt) ? "expired" : "offline";
}

/** Whether there is a brain state to show: the brain works for it, or it did and the server has not heard what the machine allows since it restarted. */
export const hasBrainState = (r: BrainReporter, adminOn: boolean): boolean => adminOn && r.on && (r.option === null ? !!r.status : r.effective !== "off");

/** Older than 1.8, the first release with the brain. */
export const tooOld = (version: string): boolean => {
  const [major, minor] = version.split(".").map(Number);
  return major! < 1 || (major === 1 && minor! < 8);
};

const WHAT: Record<BrainOutboxKind, string> = { create: "A new memory", save: "A change to your memory", request: "A change request" };

const Badge = ({ kind, children }: { kind: "ok" | "off" | "soon" | "serious" | "bad"; children: ReactNode }) => (
  <span className={`badge ${kind}`}>
    {kind === "ok" ? <IconCheck /> : kind === "off" ? <IconOff /> : kind === "soon" ? <IconClock /> : kind === "bad" ? <IconX /> : <IconWarn />}
    {children}
  </span>
);

const Rows = ({ rows }: { rows: ReadonlyArray<readonly [string, ReactNode] | null> }) => (
  <dl className="kv">
    {rows.map(
      (row) =>
        row && (
          <div className="kvrow" key={row[0]}>
            <dt>{row[0]}</dt>
            <dd>{row[1]}</dd>
          </div>
        ),
    )}
  </dl>
);

const Nothing = ({ children }: { children: ReactNode }) => <p className="mm-what">{children}</p>;

export function StatusTab({ r, adminOn, clock }: { r: BrainReporter; adminOn: boolean; clock: BrainClock }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  if (r.refused)
    return (
      <Rows
        rows={[
          [
            "Connection",
            <>
              <Badge kind="bad">Revoked</Badge> <span className="hint">Podium refuses what it sends.</span>
            </>,
          ],
          // With no accepted report on record (only a refusal), there is no date or version to give.
          ["Last report", r.version ? `${stampOf(r.lastSeenAt)}, before this server was updated to 1.8. Reporter ${r.version}.` : `None the server accepted. First refused ${stampOf(r.lastSeenAt)}.`],
          ["Sign-in", "A token over plain HTTP, refused from 1.8. It needs a reporter config."],
          ["Sessions", "Not shown on the wall. Podium only watches, so they are not stopped."],
          ["Messaging", "Nothing is sent or received. Your links and rights are kept."],
          ["Brain", "It never had the brain, so it holds no offline copy and nothing waits to be sent."],
        ]}
      />
    );
  if (!r.status && r.option === null)
    return <Nothing>{tooOld(r.version) ? "There is no brain status until this reporter is updated." : "There is no brain status until this machine's reporter has said what it allows."}</Nothing>;
  if (!hasBrainState(r, adminOn)) return <Nothing>The brain is off on this machine, so there is no connection or offline copy to show.</Nothing>;
  const status = r.status;
  if (!status) return <Nothing>The connection, the offline copy and what waits to be sent are shown here once sessions use the brain.</Nothing>;

  const contact = contactOf(r, clock.serverTime);
  const copy = status.copy;
  // What the machine allows is not known again until it reports, so the person's own choice says which mode it is.
  const mem = !!copy || (r.option === null ? r.mode === "memory" : r.effective === "memory");
  const here = contact === "live" || contact === "idle";
  const rows: (readonly [string, ReactNode] | null)[] =
    here && !clock.indexing
      ? [
          [
            "Connection",
            <>
              {contact === "live" ? <Badge kind="ok">Live</Badge> : <Badge kind="off">Idle</Badge>} <span className="hint">Last report {ago(clock.serverTime, r.lastSeenAt)}.</span>
            </>,
          ],
          !mem ? ["Offline", "Sync mode keeps no copy. A sync missed now happens when the next session starts."] : copy ? ["Offline copy", `Kept on this machine, refreshed ${stampOf(copy.at)}. Used only if Podium cannot be reached. It expires after 3 days without contact.`] : null,
        ]
      : here
        ? [
            [
              "Connection",
              <>
                <Badge kind="soon">Re-indexing</Badge> <span className="hint">The server answers that search is back shortly.</span>
              </>,
            ],
            ["In use", mem && copy ? `The offline copy from ${stampOf(copy.at)}, until the index is built.` : "Memory tools answer that search is back shortly."],
          ]
        : [
            // The reporters table's word for a reporter not heard from since the server started.
            ["Connection", <Badge kind={contact === "expired" ? "bad" : "serious"}>{r.state === "restart" ? "Not since restart" : "Offline"}</Badge>],
            mem && copy
              ? [
                  "Offline copy",
                  contact === "expired"
                    ? `Dated ${stampOf(copy.at)}. Expired ${stampOf(copyEnds(copy.at))}.`
                    : `Dated ${stampOf(copy.at)}. Expires ${stampOf(copyEnds(copy.at))}, 3 days after the last contact. It holds names, descriptions and texts of your memories and the project's, not resources.`,
                ]
              : null,
          ];

  const pages = Math.max(1, Math.ceil(status.outbox.length / pageSize));
  const at = Math.min(page, pages);
  return (
    <>
      <Rows rows={rows} />
      {(mem || status.waiting > 0) &&
        (status.waiting > 0 ? (
          <>
            <h3 className="mm-h3">Outbox: {status.waiting.toLocaleString("en-US")} waiting to be sent</h3>
            <ul className="mm-rows">
              {status.outbox.slice((at - 1) * pageSize, at * pageSize).map((x, i) => (
                <li key={`${x.at}-${(at - 1) * pageSize + i}`}>
                  <div className="mm-rmain">
                    <span className="mm-rname">{x.name}</span>
                    <span className="sub">
                      {x.kind === "request" && x.project ? `${WHAT[x.kind]} in ${x.project}` : WHAT[x.kind]}. Saved {stampOf(x.at)}.
                    </span>
                  </div>
                  <Badge kind="soon">Waiting</Badge>
                </li>
              ))}
            </ul>
            <Pager id="outbox" page={at} pageSize={pageSize} total={status.outbox.length} onPage={setPage} onSize={(n) => (setPageSize(n), setPage(1))} />
            <p className="hint">
              As this machine last reported it. Each is sent when it reaches Podium. If the memory changed in the meantime, yours is kept as a conflict in My memories, never dropped. Votes, flags and checked marks are not queued.
            </p>
          </>
        ) : (
          <p className="hint mm-gap">{contact === "live" ? "Outbox: nothing waits to be sent." : "Outbox: nothing was waiting at the last report."}</p>
        ))}
      {status.line !== null && (
        <>
          <h3 className="mm-h3" id="sl-l">
            The session's status line{contact !== "live" && <span className="hint"> at the last report</span>}
          </h3>
          <p className="code" aria-labelledby="sl-l">
            {status.line}
          </p>
        </>
      )}
    </>
  );
}
