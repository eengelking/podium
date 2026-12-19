// A project's page, or Global, in My memories (#1402, mockup/podium-my-memories.html "Projects"): the person's own memories of it and the project memories its members read, with a search, filters, a sort and a pager.
// The filters and the sort are part of the query, so a page holds exactly what is asked for. A search goes through the POST route, so no word of it is in an address. The text of a memory is drawn as text.
// A maintainer who is not an Admin gets the Project log button and the join, read and leave alert lines above the list (#1433, mockup/podium-memory-notices.html view 9).
import { useCallback, useMemo, useState } from "react";
import "./admin/admin.css";
import "./myMemories.css";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { IconPin } from "./components/Icons";
import { ProjectLogButton } from "./ProjectLog";
import { AskToMaintain, HeldLine, NoMaintainerBar, RequestsLink, useProjectState } from "./ProjectState";
import { MaintainerProposals } from "./ReviewPages";
import { useOpenConflicts } from "./SyncPages";
import { AlertLines, type AlertLine } from "./recordLines";
import { agoOf, ChatRemovedBadge, hashOf, plural, refusalOf, ScopeBadge, StateBadge, useLive, Weight } from "./memoriesView";
import { syncApi, type AccessNoticesApi, type MemoriesApi, type MemoryFilters, type MemoryListRow, type RequestsApi, type ReviewApi, type SyncApi } from "./respondApi";

export interface ProjectInfo {
  id: number;
  name: string;
  maintainer: boolean;
}

/**
 * The Source cell (#1515): where a memory made from a pin came from, by place and never by message, as the board's "Pinned in release-cutter"; the board's Chat removed badge once its conversation went.
 * Not drawn on the board, and kept until the maintainer says: "Was pinned in" once the pin is gone, "a conversation you do not read" for a reader the server tells nothing of the place (#1647), and a quiet
 * "Saved directly" for a memory saved another way.
 */
function sourceOf(m: MemoryListRow) {
  if (!m.source) return <span className="muted">Saved directly</span>;
  if (m.source.removedAt !== null) return <ChatRemovedBadge />;
  return `${m.heldByPin ? "Pinned" : "Was pinned"} in ${m.sourceWhere ?? "a conversation you do not read"}`;
}

const TYPES = ["user", "feedback", "project", "reference"] as const;
const SORTS = [
  ["changed", "Changed"],
  ["created", "Newest"],
  ["used", "Last used"],
  ["weight", "Weight"],
] as const;

export type ListTarget = { global: true } | { global: false; project: ProjectInfo };

export function MemoryListPage({ api, access, requests, review, sync = syncApi, target, admin, rev, accessRev, now }: { api: MemoriesApi; access: Pick<AccessNoticesApi, "record">; requests?: RequestsApi; review?: ReviewApi; sync?: SyncApi; target: ListTarget; admin: boolean; rev: number; accessRev: number; now: number }) {
  const [q, setQ] = useState("");
  const [said, setSaid] = useState("");
  const [type, setType] = useState("");
  const [scope, setScope] = useState<"" | "personal" | "project">("");
  const [tag, setTag] = useState("");
  const [sort, setSort] = useState<NonNullable<MemoryFilters["sort"]>>("changed");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [more, setMore] = useState<{ rows: MemoryListRow[]; cursor: string | null } | null>(null);
  const [data, setData] = useState<{ total: number; rows: MemoryListRow[]; page: number; pageSize: number; more?: boolean; cursor?: string | null } | null>(null);
  const [err, setErr] = useState("");
  const [alerts, setAlerts] = useState<AlertLine[]>([]);
  const projectId = target.global ? null : target.project.id;
  const name = target.global ? "Global" : target.project.name;
  const words = q.trim();
  const searching = words !== "";
  // A person who maintains the project and is not an Admin reads its log here; an Admin reads the same lines in Admin > Memories (#1433).
  const logs = !target.global && target.project.maintainer && !admin;
  // What the project says of itself: no maintainer, the person's ask, the requests that wait and the memories flags hold back (#1404).
  const project = useProjectState(requests, projectId, rev);
  const ps = project.state;
  // The memories a sync found in conflict (#1677): their row says Conflict.
  const conflicts = useOpenConflicts(sync, rev);

  const filters = useMemo(
    (): MemoryFilters => ({ ...(target.global ? { project: "global" as const } : { project: target.project.id }), ...(scope ? { kind: scope } : {}), ...(type ? { type } : {}), ...(tag ? { tag } : {}), sort, page, pageSize }),
    [target, scope, type, tag, sort, page, pageSize],
  );

  const load = useCallback(async () => {
    try {
      if (searching) {
        const r = await api.search({ query: words, ...(type ? { type } : {}), ...(scope ? { kind: scope } : {}), ...(tag ? { tags: [tag] } : {}), limit: 25 });
        // The index finds across every project of the person's, so the page keeps the rows of this one.
        const here = r.rows.filter((m) => (projectId === null ? m.projectId === null && m.kind === "personal" : m.projectId === projectId));
        setData({ total: here.length, rows: here, page: 1, pageSize: here.length || 1, more: r.more, cursor: r.cursor });
        setMore(null);
      } else {
        const r = await api.list(filters);
        setData(r);
        setMore(null);
      }
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, filters, searching, words, type, scope, tag, projectId]);
  const key = JSON.stringify([filters, words]);
  useLive(rev, load, key);

  useLive(
    accessRev,
    useCallback(async () => {
      if (!logs || projectId === null) return;
      try {
        const r = await access.record(projectId, 1, 25);
        setAlerts(r.rows.flatMap((x) => (x.source === "alert" ? [{ seq: x.seq, t: x.t, head: x.head, rest: x.rest, active: x.active, byName: x.byName }] : [])));
      } catch {
        setAlerts([]);
      }
    }, [access, logs, projectId]),
    String(projectId),
  );

  const loadMore = async () => {
    const cursor = more?.cursor ?? data?.cursor;
    if (!cursor) return;
    try {
      const r = await api.search({ query: words, ...(type ? { type } : {}), ...(scope ? { kind: scope } : {}), ...(tag ? { tags: [tag] } : {}), limit: 25, cursor });
      const here = r.rows.filter((m) => (projectId === null ? m.projectId === null && m.kind === "personal" : m.projectId === projectId));
      setMore({ rows: [...(more?.rows ?? []), ...here], cursor: r.cursor });
    } catch (e) {
      setErr(refusalOf(e));
    }
  };

  const rows = [...(data?.rows ?? []), ...(more?.rows ?? [])];
  const hasMore = searching && (more ? more.cursor !== null : data?.more === true);
  const filtered = searching || type !== "" || scope !== "" || tag !== "";
  const clear = () => {
    setQ("");
    setType("");
    setScope("");
    setTag("");
    setPage(1);
  };
  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };

  return (
    <>
      <PageHeader
        title={name}
        lead={target.global ? "Your own preferences, which your agents use in every project. Only you and your agents see them." : `What your agents remember in ${name}, and the project memories its members read. Open a memory to read it, fix it or delete it.`}
        actions={
          logs || ps ? (
            <div className="row2">
              {ps && <RequestsLink state={ps} />}
              {logs && <ProjectLogButton onOpen={() => (window.location.hash = hashOf({ view: "projectLog", id: projectId! }))} />}
            </div>
          ) : undefined
        }
      />
      {ps && <NoMaintainerBar state={ps} />}
      {ps && requests && (
        <div className="mm-askline">
          <AskToMaintain api={requests} state={ps} onChanged={project.set} onSaid={setSaid} />
        </div>
      )}
      {said && (
        <p className="hint" role="status">
          {said}
        </p>
      )}
      {review && !target.global && target.project.maintainer && <MaintainerProposals api={review} projectId={target.project.id} projectName={target.project.name} rev={rev} />}
      {logs && alerts.length > 0 && <AlertLines alerts={alerts} project={() => `${name}: a join, read and leave`} />}
      <Panel>
        <div className="tool">
          <div className="f grow mm-search">
            <label htmlFor="mm-q">Search</label>
            <input id="mm-q" className="field" type="search" value={q} onChange={(e) => reset(setQ)(e.target.value)} placeholder="Words in the title, description, text and tags" aria-describedby="mm-q-help" />
          </div>
          <div className="f">
            <label htmlFor="mm-type">Type</label>
            <select id="mm-type" className="field" value={type} onChange={(e) => reset(setType)(e.target.value)}>
              <option value="">All</option>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          {!target.global && (
            <div className="f">
              <label htmlFor="mm-scope">Scope</label>
              <select id="mm-scope" className="field" value={scope} onChange={(e) => reset(setScope)(e.target.value as "" | "personal" | "project")}>
                <option value="">All</option>
                <option value="personal">Personal</option>
                <option value="project">Project memory</option>
              </select>
            </div>
          )}
          <div className="f">
            <label htmlFor="mm-tag">Tag</label>
            <input id="mm-tag" className="field mm-short" value={tag} onChange={(e) => reset(setTag)(e.target.value.trim().toLowerCase())} placeholder="One tag" maxLength={60} />
          </div>
          <div className="f">
            <label htmlFor="mm-sort">Sort by</label>
            <select id="mm-sort" className="field" value={sort} onChange={(e) => reset(setSort)(e.target.value as typeof sort)} disabled={searching}>
              {SORTS.map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="mm-found" role="status" id="mm-q-help">
          {filtered && data ? (
            <>
              <span>{searching ? `${plural(rows.length, "memory", "memories")} found${hasMore ? " so far" : ""}, ranked by weight.` : `${plural(data.total, "memory", "memories")} match.`}</span>
              <button type="button" className="btn sm" onClick={clear}>
                Clear search and filters
              </button>
            </>
          ) : (
            <span className="hint">Search looks in the title, description, text and tags, across all your projects; this page shows the ones in {name}.</span>
          )}
        </p>
        {err && !data ? (
          <div className="errbox" role="alert">
            {err}
          </div>
        ) : !data ? (
          <p className="hint mm-pad">Loading…</p>
        ) : rows.length === 0 ? (
          <div className="none">
            <b>{filtered ? "No memory matches" : "No memories yet"}</b>
            <p className="hint">{filtered ? "Clear the search, or set a filter back to All." : target.global ? "A Global memory is a preference about you. An agent saves one when you ask it to remember something for every project." : "Your agents save memories here once the brain is on for one of your machines, in My reporters."}</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-fixed" aria-label={`Memories in ${name}`} data-testid="memory-list">
                <colgroup>
                  <col />
                  <col className="mm-w190" />
                  <col className="mm-w90" />
                  <col className="mm-w130" />
                  <col className="mm-w100" />
                  <col className="mm-w120" />
                  <col className="mm-w110" />
                  <col className="mm-w110" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Memory</th>
                    <th scope="col">Source</th>
                    <th scope="col">Type</th>
                    <th scope="col">Scope</th>
                    <th scope="col">State</th>
                    <th scope="col">Weight</th>
                    <th scope="col">Changed</th>
                    <th scope="col">Last used</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => (
                    <tr key={m.id} data-row={m.id}>
                      <td className="name">
                        <div className="mm-cell">
                          <span className="mm-titleline">
                            {m.pinned && (
                              <span className="mm-pin" title="Pinned">
                                <IconPin />
                                <span className="vh">Pinned: </span>
                              </span>
                            )}
                            <a className="mm-open" href={hashOf({ view: "memory", id: m.id })}>
                              {m.name}
                            </a>
                            {m.kind === "project" && <span className="hint mm-by">by {m.writtenByName}</span>}
                          </span>
                          <span className="mm-desc">{m.description}</span>
                          {m.tags.length > 0 && (
                            <span className="mm-rowtags">
                              {m.tags.map((t) => (
                                <button key={t} type="button" className="chip mm-tag" onClick={() => reset(setTag)(t)}>
                                  {t}
                                </button>
                              ))}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="mm-c" data-l="Source" data-testid="memory-source">
                        {/* Where a memory made from a pin came from (#1515, the board's Source column): the place, never the message. */}
                        {sourceOf(m)}
                      </td>
                      <td className="mm-c" data-l="Type">
                        {m.type}
                      </td>
                      <td className="mm-c" data-l="Scope">
                        <ScopeBadge kind={m.kind} />
                      </td>
                      <td className="mm-c" data-l="State">
                        <StateBadge state={m.state} flaggers={m.flaggers} hidden={m.hidden} conflict={conflicts.has(m.id)} />
                      </td>
                      <td className="mm-c" data-l="Weight">
                        <Weight w={m.weight} />
                      </td>
                      <td className="mm-c muted" data-l="Changed">
                        <time dateTime={new Date(m.updatedAt).toISOString()}>{agoOf(m.updatedAt, now)}</time>
                      </td>
                      <td className="mm-c muted" data-l="Last used">
                        {agoOf(m.lastUsed, now)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {searching ? (
              hasMore && (
                <div className="mm-acts">
                  <button type="button" className="btn" onClick={() => void loadMore()}>
                    Show more
                  </button>
                </div>
              )
            ) : (
              <Pager id="mm-pager" page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
            )}
          </div>
        )}
        {ps && !ps.you.maintainer && <HeldLine held={ps.held} />}
      </Panel>
    </>
  );
}
