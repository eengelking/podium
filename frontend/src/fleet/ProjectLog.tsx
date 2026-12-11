// A project's log for its maintainers who are not Admins (#1433, SPEC 13.13, mockup/podium-memory-notices.html view 5): every touch of a project memory and every change that gives or takes access to
// the project, with who and when, and the join, read and leave alert's line above the table. Never a memory's text, and nothing here can be removed. A person who is not a maintainer is told so;
// a project with no maintainer has no log (its members are told in the corner and read nothing here). It reads again each time the stream's `access-notices` counter moves.
import { useEffect, useMemo, useState } from "react";
import "./admin/admin.css";
import { Pager } from "./admin/Pager";
import { IconBack, IconCheck, IconClock, IconX } from "./components/Icons";
import { PageHeader, Panel } from "./admin/Page";
import { AlertLines, wordsOf, whenOf, type AlertLine } from "./recordLines";
import { RespondError, type AccessNoticesApi, type ProjectRecordRead } from "./respondApi";

/** The "Project log" button of a project's page, for a maintainer who is not an Admin. An Admin reads the same lines in Admin > Memories > Memory record. */
export function ProjectLogButton({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" className="btn" data-testid="project-log-button" onClick={onOpen}>
      Project log
    </button>
  );
}

/** The outcome of a line as a shape, a word and a colour: Asked is waiting, Appointed and Approved are done, and a withdrawn or rejected line is closed without one. */
function OutcomePill({ outcome }: { outcome: string }) {
  const done = /^(appointed|another person appointed|approved|cleared)$/i.test(outcome);
  const open = /^(asked|sent|flagged)$/i.test(outcome);
  if (open)
    return (
      <span className="badge soon">
        <IconClock />
        {outcome}
      </span>
    );
  return (
    <span className="badge off">
      {done ? <IconCheck /> : <IconX />}
      {outcome}
    </span>
  );
}

const refusal = (e: unknown): string =>
  e instanceof RespondError && e.body.code === "not-a-maintainer" ? "You are not a maintainer of this project, so its log is not yours to read." : e instanceof Error ? e.message : "the server did not answer";

/** `back` is where the project's own page is, which My memories gives so the log has a way back (#1402). */
export function ProjectLogPage({ api, projectId, rev, back, embedded }: { api: Pick<AccessNoticesApi, "record">; projectId: number; rev: number; back?: { href: string; label: string }; embedded?: boolean }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [data, setData] = useState<ProjectRecordRead | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    api.record(projectId, page, pageSize).then(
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
  }, [api, projectId, page, pageSize, rev]);
  const name = data?.project ?? "";
  const alerts = useMemo(
    (): AlertLine[] => (data?.rows ?? []).flatMap((r) => (r.source === "alert" ? [{ seq: r.seq, t: r.t, head: r.head, rest: r.rest, active: r.active, byName: r.byName }] : [])),
    [data],
  );
  // The Outcome column is there when the log holds a line that has one: an ask to maintain, a flag or a request (#1404).
  const outcomes = (data?.rows ?? []).some((r) => "outcome" in r);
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
                  <table className="ptab mm-list mm-namefirst" aria-label={`Log of ${name}`} data-testid="project-log">
                    <thead>
                      <tr>
                        <th scope="col">When</th>
                        {outcomes && <th scope="col">Outcome</th>}
                        <th scope="col">Who</th>
                        <th scope="col">What happened</th>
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
                            {outcomes && (
                              <td className="mm-c" data-l="Outcome">
                                {"outcome" in r && <OutcomePill outcome={r.outcome} />}
                              </td>
                            )}
                            <td className="mm-c" data-l="Who">
                              {w.who}
                            </td>
                            <td className="name" data-l="What happened">
                              {w.what}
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
