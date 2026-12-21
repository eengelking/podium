// A project's log for its maintainers who are not Admins (#1433, SPEC 13.13, mockup/podium-memory-notices.html view 5): every touch of a project memory and every change that gives or takes access to
// the project, with who and when, and the join, read and leave alert's line above the table. Never a memory's text, and nothing here can be removed. A person who is not a maintainer is told so;
// a project with no maintainer has no log (its members are told in the corner and read nothing here). It reads again each time the stream's `access-notices` counter moves.
import { useEffect, useMemo, useState } from "react";
import "./admin/admin.css";
import { Pager } from "./admin/Pager";
import { IconBack, IconCheck, IconClock, IconWarn, IconX } from "./components/Icons";
import { PageHeader, Panel } from "./admin/Page";
import { Named } from "./logWords";
import { AlertLines, wordsOf, whenOf, type AlertLine, type LineOutcome } from "./recordLines";
import { RespondError, type AccessNoticesApi, type AskLine, type ProjectRecordRead } from "./respondApi";

/** The "Project log" button of a project's page, for a maintainer who is not an Admin. An Admin reads the same lines in Admin > Memories > Memory record. */
export function ProjectLogButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="btn" data-testid="project-log-button" onClick={onOpen}>
      Project log
    </button>
  );
}

/** How a request ended, or that the memory changed, in the Outcome column (#1680, board 5b): a shape, a word and a colour. */
export function LogOutcome({ outcome }: { outcome: LineOutcome }) {
  if (outcome === "changed") return <span className="chip">Changed</span>;
  if (outcome === "stale")
    return (
      <span className="badge serious">
        <IconWarn />
        Out of date
      </span>
    );
  return (
    <span className="badge off">
      {outcome === "approved" ? <IconCheck /> : <IconX />}
      {outcome === "approved" ? "Approved" : outcome === "rejected" ? "Rejected" : "Withdrawn"}
    </span>
  );
}

/** How an ask to maintain stands, as a shape, a word and a colour: Asked is waiting, Appointed and Another person appointed are done, and Withdrawn is closed without one (board 7d). */
function OutcomePill({ outcome }: { outcome: AskLine["outcome"] }) {
  if (outcome === "asked")
    return (
      <span className="badge soon">
        <IconClock />
        Asked
      </span>
    );
  if (outcome === "withdrawn")
    return (
      <span className="badge off">
        <IconX />
        Withdrawn
      </span>
    );
  return (
    <span className="badge off">
      <IconCheck />
      {outcome === "appointed" ? "Appointed" : "Another person appointed"}
    </span>
  );
}

/** What an ask says in a sentence: names and times, never a reason. The person appointed is not in the ask, so "another person" says only what is known. */
function askWords(a: AskLine): string {
  const closed = a.endedAt === null ? "" : `Closed ${whenOf(a.endedAt)}. `;
  switch (a.outcome) {
    case "asked":
      return a.madeWhenNoMaintainer ? "Asked to maintain. It waits for a maintainer to be appointed." : "Asked to maintain. It waits for a decision from the maintainers.";
    case "appointed":
      return `${closed}${a.person} was appointed a maintainer.`;
    case "other-appointed":
      return `${closed}Another person was appointed a maintainer.`;
    default:
      return `${closed}Withdrawn by the person who made it.`;
  }
}

const refusal = (e: unknown): string =>
  e instanceof RespondError && e.body.code === "not-a-maintainer" ? "You are not a maintainer of this project, so its log is not yours to read." : e instanceof Error ? e.message : "the server did not answer";

/** `back` is where the project's own page is, which My memories gives so the log has a way back (#1402). */
export function ProjectLogPage({ api, projectId, rev, back, embedded }: { api: Pick<AccessNoticesApi, "record">; projectId: number; rev: number; back?: { href: string; label: string }; embedded?: boolean }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [askPage, setAskPage] = useState(1);
  const [askSize, setAskSize] = useState(50);
  const [data, setData] = useState<ProjectRecordRead | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    api.record(projectId, page, pageSize, askPage, askSize).then(
      (d) => {
        if (!live) return;
        setData(d);
        setErr("");
      },
      (e: unknown) => {
        if (live) setErr(refusal(e));
      },
    );
    return () => {
      live = false;
    };
  }, [api, projectId, page, pageSize, askPage, askSize, rev]);
  const name = data?.project ?? "";
  const alerts = useMemo(
    (): AlertLine[] => (data?.rows ?? []).flatMap((r) => (r.source === "alert" ? [{ seq: r.seq, t: r.t, head: r.head, rest: r.rest, active: r.active, byName: r.byName }] : [])),
    [data],
  );
  const body = (
    <>
      {back && (
        <a className="back mm-backrow" href={back.href}>
          <IconBack /> {back.label}
        </a>
      )}
      <PageHeader title={name ? `${name}: log` : "Project log"} lead="Every touch of a memory, and every change that gives or takes access to this project, with who and when. Never the text. Nothing here can be removed." />
      {err && !data ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !data ? (
        <p className="hint">Loading…</p>
      ) : (
        <>
          <AlertLines alerts={alerts} project={() => `${name}: a join, read and leave`} />
          <Panel>
            {data.total === 0 ? (
              <div className="none">
                <b>Nothing has happened yet</b>
                <p className="hint">A touch of a memory, and each access change, appears here.</p>
              </div>
            ) : (
              <div className="mm-tbox">
                <div className="tw2">
                  <table className="ptab mm-list mm-fixed" aria-label={`Log of ${name}`} data-testid="project-log">
                    <colgroup>
                      <col className="mm-w130" />
                      <col className="mm-w130" />
                      <col />
                      <col className="mm-w130" />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">When</th>
                        <th scope="col">Outcome</th>
                        <th scope="col">What</th>
                        <th scope="col">Who</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((r) => {
                        const w = wordsOf(r, name);
                        return (
                          <tr key={`${r.source}|${r.seq}`}>
                            <td className="mm-c" data-l="When">
                              {whenOf(r.t)}
                            </td>
                            <td className="mm-c" data-l="Outcome">
                              {w.outcome && <LogOutcome outcome={w.outcome} />}
                            </td>
                            <td className="mm-c name" data-l="What">
                              {w.log && r.source === "memory" ? <Named words={w.log} id={r.memoryId} open={r.memoryOpenable === true} /> : w.what}
                            </td>
                            <td className="mm-c name" data-l="Who">
                              {w.who}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <Pager
                  id="project-log-pager"
                  page={data.page}
                  pageSize={data.pageSize}
                  total={data.total}
                  onPage={setPage}
                  onSize={(s) => {
                    setPageSize(s);
                    setPage(1);
                  }}
                />
              </div>
            )}
          </Panel>
          {data.asks.total > 0 && (
            <Panel>
              <div className="mm-pad mm-headrow">
                <h2 className="mm-h3 mm-nomargin">Asks to maintain {name}</h2>
                <span className="hint">Who asked, and how each ask ended. An ask stays here after it ends.</span>
              </div>
              <div className="mm-tbox">
                <div className="tw2">
                  <table className="ptab mm-list mm-fixed" aria-label={`Asks to maintain ${name}`} data-testid="project-asks">
                    <colgroup>
                      <col className="mm-w130" />
                      <col className="mm-w190" />
                      <col className="mm-w130" />
                      <col />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">Asked</th>
                        <th scope="col">Outcome</th>
                        <th scope="col">Who</th>
                        <th scope="col">What happened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.asks.rows.map((a) => (
                        <tr key={a.id}>
                          <td className="mm-c" data-l="Asked">
                            {whenOf(a.askedAt)}
                          </td>
                          <td className="mm-c" data-l="Outcome">
                            <OutcomePill outcome={a.outcome} />
                          </td>
                          <td className="mm-c" data-l="Who">
                            {a.person}
                          </td>
                          <td className="name" data-l="What happened">
                            {askWords(a)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Pager
                  id="project-asks-pager"
                  page={data.asks.page}
                  pageSize={data.asks.pageSize}
                  total={data.asks.total}
                  onPage={setAskPage}
                  onSize={(s) => {
                    setAskSize(s);
                    setAskPage(1);
                  }}
                />
              </div>
            </Panel>
          )}
        </>
      )}
    </>
  );
  if (embedded) return body;
  return (
    <main className="adminv" aria-label="Project log">
      <div className="apage">
        <div className="apage-in">{body}</div>
      </div>
    </main>
  );
}
