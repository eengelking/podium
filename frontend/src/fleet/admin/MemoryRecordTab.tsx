// Admin > Memories > Memory record (#1433, #1403, SPEC 13.8 and 13.13, mockup/podium-memory-notices.html view 5 and mockup/podium-admin-memories.html "the record"): every Admin read of a person's memories or of a project's they are
// not a member of, every delete and purge, and the join, read and leave alert of every project, newest first. The alert shows for 30 days as a red line above the table with no X, then as a quiet line with an X that hides
// it in this browser only; the table keeps every line. It holds names, counts and times, never a memory's text, and it is what the people were told. It reads again each time the stream's `access-notices` counter moves.
import { useContext, useEffect, useMemo, useState } from "react";
import { AlertLines, whenOf, type AlertLine } from "../recordLines";
import { SharedFleet } from "../useFleet";
import { query, type AdminApi, type Paged } from "./adminApi";
import { toldNames, type BrainRecord } from "./brainAdmin";
import { Pager } from "./Pager";
import { Choice, Panel } from "./Page";
import { useList } from "./useList";

export const RECORD_LEAD = "Admin reads and deletes of memories, and every join, read and leave alert of a project, newest first. It holds names, counts and times, never the text of a memory.";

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

type Show = "all" | "reads" | "deletes" | "alerts";
const SHOWS: [Show, string][] = [
  ["all", "All"],
  ["reads", "Reads"],
  ["deletes", "Deletes and purges"],
  ["alerts", "Join, read and leave"],
];
/** The most a merged list reads of each kind: the server's largest page. Past it, a choice above pages the rest. */
const MERGED = 100;

/** One line of the table, whichever record it came from. */
interface Line {
  key: string;
  t: number;
  who: string;
  what: string;
  about: string;
  told: string;
}

export function MemoryRecordTab({ api, onCount, onLocked }: { api: AdminApi; onCount: (n: number) => void; onLocked: () => void }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [show, setShow] = useState<Show>("all");
  const rev = useContext(SharedFleet)?.accessNoticesRev ?? 0;
  const merged = show === "all";
  // The alerts are always read, for the red line above the table; the reads and deletes unless the choice is the alerts alone.
  const alerts = useList<Paged<AlertRecord>>(api, `/brain/access-alerts${query(show === "alerts" ? { page, pageSize } : { page: 1, pageSize: MERGED })}`, onLocked);
  const record = useList<BrainRecord>(api, show === "alerts" ? null : `/brain/record${query(merged ? { show: "all", page: 1, pageSize: MERGED } : { show, page, pageSize })}`, onLocked);
  const { reload: reloadAlerts } = alerts;
  const { reload: reloadRecord } = record;
  // An alert written, a read made or a delete told is read at once, not at the next visit.
  useEffect(() => {
    if (rev > 0) {
      reloadAlerts();
      reloadRecord();
    }
  }, [rev, reloadAlerts, reloadRecord]);
  const a = alerts.data;
  const r = show === "alerts" ? null : record.data;
  const ready = a !== null && (show === "alerts" || r !== null);
  const lines = useMemo((): Line[] => {
    const fromAlerts: Line[] = (a?.rows ?? []).map((x) => ({ key: `a${x.id}`, t: x.t, who: x.byName, what: x.head, about: x.projectName, told: "" }));
    const fromRecord: Line[] = (r?.rows ?? []).map((x) => ({ key: `r${x.what}${x.at}${x.admin}${x.aboutId}`, t: x.at, who: x.admin, what: x.text, about: x.about, told: toldNames({ names: x.told, more: x.toldMore }) }));
    if (show === "alerts") return fromAlerts;
    if (show !== "all") return fromRecord;
    const all = [...fromAlerts, ...fromRecord].sort((p, q) => q.t - p.t);
    return all.slice((page - 1) * pageSize, page * pageSize);
  }, [a, r, show, page, pageSize]);
  const total = show === "alerts" ? (a?.total ?? 0) : show === "all" ? (a?.total ?? 0) + (r?.total ?? 0) : (r?.total ?? 0);
  useEffect(() => {
    if (show === "all" && ready) onCount(total);
  }, [show, ready, total, onCount]);
  const alertLines = useMemo((): AlertLine[] => (a?.rows ?? []).map((x) => ({ seq: x.id, t: x.t, head: x.head, rest: x.rest, active: x.active, project: x.projectName, byName: x.byName })), [a]);
  const error = alerts.error ?? (show === "alerts" ? null : record.error);
  const cut = merged && ((a?.total ?? 0) > MERGED || (r?.total ?? 0) > MERGED);
  return (
    <>
      {error && (
        <div className="err" role="alert">
          Could not load the memory record ({error}).
        </div>
      )}
      {a && <AlertLines alerts={alertLines} project={(x) => `${x.project ?? "a project"}: a join, read and leave`} />}
      <Panel>
        <div className="tool">
          <Choice
            label="Show"
            value={show}
            options={SHOWS}
            onChange={(v) => {
              setShow(v);
              setPage(1);
            }}
          />
        </div>
        {!ready ? (
          !error && <div className="empty">Loading…</div>
        ) : total === 0 ? (
          <div className="none">
            <b>Nothing has happened yet</b>
            <p className="hint">An Admin's read or delete, and each join, read and leave alert, appears here, and stays.</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-namefirst" aria-label="Memory record" data-testid="memory-record">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What happened</th>
                    <th scope="col">About</th>
                    <th scope="col">Told</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.key}>
                      <td className="mm-c" data-l="When">
                        {whenOf(l.t)}
                      </td>
                      <td className="mm-c" data-l="Who">
                        {l.who}
                      </td>
                      <td className="name" data-l="What happened">
                        {l.what}
                      </td>
                      <td className="mm-c" data-l="About">
                        {l.about}
                      </td>
                      <td className="mm-c" data-l="Told">
                        {l.told}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {cut && <p className="hint">The newest {MERGED} of each kind are listed here. Choose Reads, Deletes and purges or Join, read and leave to page through the rest.</p>}
            <Pager
              id="memory-record-pager"
              page={page}
              pageSize={pageSize}
              total={merged ? Math.min(a?.total ?? 0, MERGED) + Math.min(r?.total ?? 0, MERGED) : total}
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
