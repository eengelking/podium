// Admin > Memories > Memory record (#1433, SPEC 13.13, mockup/podium-memory-notices.html view 5): the join, read and leave alert of every project, newest first. The alert shows for 30 days as a
// red line above the table with no X, then as a quiet line with an X that hides it in this browser only; the table keeps every line for good. It holds names, counts and times, never a memory's text,
// and it is what the alert already told the Admins. It reads again each time the stream's `access-notices` counter moves.
import { useContext, useEffect, useMemo, useState } from "react";
import { AlertLines, whenOf, type AlertLine } from "../recordLines";
import { SharedFleet } from "../useFleet";
import { query, type AdminApi, type Paged } from "./adminApi";
import { Pager } from "./Pager";
import { Panel } from "./Page";
import { useList } from "./useList";

export const RECORD_LEAD = "Every join, read and leave alert of a project, newest first, and the changes that give or take access to it. It holds names, counts and times, never the text of a memory.";

/** One alert as the Admin's record holds it. */
interface AlertRecord {
  id: number;
  t: number;
  projectId: number;
  projectName: string;
  byName: string;
  head: string;
  rest: string;
  active: boolean;
}

export function MemoryRecordTab({ api, onCount, onLocked }: { api: AdminApi; onCount: (n: number) => void; onLocked: () => void }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const rev = useContext(SharedFleet)?.accessNoticesRev ?? 0;
  const list = useList<Paged<AlertRecord>>(api, `/brain/access-alerts${query({ page, pageSize })}`, onLocked);
  const { reload } = list;
  // An alert written or an access change told is read at once, not at the next visit.
  useEffect(() => {
    if (rev > 0) reload();
  }, [rev, reload]);
  const d = list.data;
  useEffect(() => {
    if (d) onCount(d.total);
  }, [d, onCount]);
  const alerts = useMemo((): AlertLine[] => (d?.rows ?? []).map((r) => ({ seq: r.id, t: r.t, head: r.head, rest: r.rest, active: r.active, project: r.projectName, byName: r.byName })), [d]);
  return (
    <>
      {list.error && (
        <div className="err" role="alert">
          Could not load the memory record ({list.error}).
        </div>
      )}
      {d && <AlertLines alerts={alerts} project={(a) => `${a.project ?? "a project"}: a join, read and leave`} />}
      <Panel>
        {!d ? (
          !list.error && <div className="empty">Loading…</div>
        ) : d.total === 0 ? (
          <div className="none">
            <b>Nothing has happened yet</b>
            <p className="hint">A join, read and leave alert appears here, and stays.</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-namefirst" aria-label="Memory record" data-testid="memory-record">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">Project</th>
                    <th scope="col">What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="mm-c" data-l="When">
                        {whenOf(r.t)}
                      </td>
                      <td className="mm-c" data-l="Who">
                        {r.byName}
                      </td>
                      <td className="mm-c" data-l="Project">
                        {r.projectName}
                      </td>
                      <td className="name" data-l="What happened">
                        {r.head}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager
              id="memory-record-pager"
              page={d.page}
              pageSize={d.pageSize}
              total={d.total}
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
  );
}
