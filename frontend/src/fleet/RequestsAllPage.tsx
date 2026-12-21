// The Requests page of My memories (#1680, mockup/podium-align-my-memories.html section 18): the requests of every project the person maintains, at #/me/memories/requests, with the project's name under the
// memory's. A row opens the request in the same window as a project's own Requests page. It holds no project the person does not maintain, so it is never an Admin's read. A request's text is data: text nodes only.
import { useCallback, useState } from "react";
import "./admin/admin.css";
import "./myMemories.css";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { hashOf, useLive } from "./memoriesView";
import { decidedWords, dayWords, fromWords, KIND_LABEL, madeFromCell } from "./requestParts";
import { Empty, FindingPill, requestRefusal, RequestWindow, ResultPill, StatePill } from "./RequestsPage";
import type { MaintainedRequests, RequestsApi } from "./respondApi";

interface Props {
  api: RequestsApi;
  /** The signed-in person's id, to mark their own line in "Who can decide this". */
  meId: number | null;
  rev: number;
  /** The request opened in its window. */
  open?: string;
}

const PAGE_SIZE = 50;
/** The pager is drawn only for a list longer than this (board 18). */
const PAGER_ABOVE = 25;

export function RequestsAllPage({ api, meId, rev, open }: Props) {
  const [tab, setTab] = useState<"pending" | "decided">("pending");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const [data, setData] = useState<MaintainedRequests | null>(null);
  const [err, setErr] = useState("");
  const [said, setSaid] = useState("");

  const load = useCallback(async () => {
    try {
      // Newest first: by when it was sent, and the decided ones by when they were decided.
      setData(await api.maintained({ state: tab, q: q.trim(), sort: tab === "pending" ? "sent" : "decided", dir: "desc", page, pageSize }));
      setErr("");
    } catch (e) {
      setErr(requestRefusal(e));
    }
  }, [api, tab, q, page, pageSize]);
  const reload = useLive(rev, load, `${tab}|${q}|${page}|${pageSize}`);

  const choose = (next: "pending" | "decided") => {
    setTab(next);
    setPage(1);
  };
  const close = () => {
    window.location.hash = hashOf({ view: "requestsAll" });
  };
  const head = <PageHeader title="Requests" lead="Members and their agents ask for changes to your project memories. You decide them. Nothing changes until you approve." />;
  const pending = tab === "pending";

  return (
    <>
      {head}
      {said && (
        <p className="hint" role="status" data-testid="requests-said">
          {said}
        </p>
      )}
      {err && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      {!data ? (
        !err && <p className="hint mm-pad">Loading…</p>
      ) : (
        <Panel>
          <div className="tool">
            <div className="f">
              <span className="lab" aria-hidden="true">
                Show
              </span>
              <span className="seg" role="group" aria-label="Show requests">
                <button type="button" aria-pressed={pending} onClick={() => choose("pending")}>
                  Pending {data.counts.pending}
                </button>
                <button type="button" aria-pressed={!pending} onClick={() => choose("decided")}>
                  Decided {data.counts.decided}
                </button>
              </span>
            </div>
            <div className="f grow">
              <label htmlFor="rqa-q">Search requests</label>
              <input id="rqa-q" className="field" type="search" value={q} placeholder="A memory name or a person" onChange={(e) => (setQ(e.target.value), setPage(1))} />
            </div>
          </div>
          {data.rows.length === 0 ? (
            q.trim() !== "" ? (
              <div className="none">
                <b>No request matches “{q.trim()}”.</b>
                <p className="hint">
                  Search a memory name or a person.{" "}
                  <button type="button" className="btn sm" onClick={() => setQ("")}>
                    Clear search
                  </button>
                </p>
              </div>
            ) : (
              <Empty tab={tab} q="" name="" onClear={() => setQ("")} mine={false} />
            )
          ) : (
            <div className="mm-tbox">
              <div className="tw2">
                <table className="ptab mm-list mm-fixed" data-testid="requests-table" data-tab={tab}>
                  <caption className="vh">{pending ? "Pending requests, newest first" : "Decided requests, newest first"}</caption>
                  <colgroup>
                    <col className="mm-p34" />
                    <col className="mm-p17" />
                    <col className="mm-p9" />
                    <col className="mm-p12" />
                    <col className="mm-p12" />
                    <col className="mm-p16" />
                  </colgroup>
                  <thead>
                    <tr>
                      {(pending ? ["Memory", "From", "Kind", "Made from", "Sent", "State"] : ["Memory", "From", "Kind", "Result", "Decided by", "Decided"]).map((h) => (
                        <th key={h} scope="col">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.id} data-row={r.id}>
                        <td className="mm-c name" data-l="Memory">
                          <div className="mm-cell">
                            <button type="button" className="mm-open mono" aria-haspopup="dialog" onClick={() => (window.location.hash = hashOf({ view: "requestsAll", request: r.id }))}>
                              {r.name ?? "a memory"}
                            </button>
                            <span className="mm-desc">{r.projectName}</span>
                          </div>
                        </td>
                        <td className="mm-c" data-l="From">
                          {fromWords(r)}
                        </td>
                        <td className="mm-c mm-kind" data-l="Kind">
                          {KIND_LABEL[r.action]}
                        </td>
                        {pending ? (
                          <>
                            <td className="mm-c" data-l="Made from">
                              {madeFromCell(r)}
                            </td>
                            <td className="mm-c" data-l="Sent">
                              {dayWords(r.createdAt)}
                            </td>
                            <td className="mm-c" data-l="State">
                              <StatePill r={r} /> <FindingPill r={r} />
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="mm-c" data-l="Result">
                              <ResultPill r={r} />
                            </td>
                            <td className="mm-c" data-l="Decided by">
                              {decidedWords(r)}
                            </td>
                            <td className="mm-c" data-l="Decided">
                              {r.decidedAt === null ? "" : dayWords(r.decidedAt)}
                            </td>
                          </>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {data.total > PAGER_ABOVE && <Pager id="rqa-pager" back="Back" page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
            </div>
          )}
        </Panel>
      )}
      {open && (
        <RequestWindow
          key={open}
          api={api}
          id={open}
          role="maintainer"
          project={data?.rows.find((r) => r.id === open)?.projectName}
          meId={meId}
          confirm={false}
          countBar
          onClose={close}
          onDecided={(words) => {
            setSaid(words);
            close();
            void reload();
          }}
          onStale={() => void reload()}
        />
      )}
    </>
  );
}
