// A project's page, or Global, in My memories (#1402, #1674, mockup/podium-align-my-memories.html sections 8 to 11 and 15): the person's own memories of it and the project memories its members read, with a search, filters,
// quick filters, sortable columns, a row menu, bulk actions, tags in place and a pager that shows only above 25 rows.
// The page reads the whole list once (the server sends every memory the filters read, with what each needs), so the filters, the sort and the pages never ask again; a search goes through the POST route, so no word of it is in an
// address. The text of a memory is drawn as text.
// A maintainer who is not an Admin gets the Project log button and the join, read and leave alert lines above the list (#1433, mockup/podium-memory-notices.html view 9).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./admin/admin.css";
import "./myMemories.css";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { IconPin, IconX } from "./components/Icons";
import { dropNotice, raiseNotice, sayStatus } from "./components/noticeStore";
import { Tip } from "./components/Tip";
import { BulkTagDialog, BulkUntagDialog, DeleteDialog, RenameDialog, ShareDialog, VoteDownDialog, type Said } from "./MemoryListDialogs";
import { ListScopeBadge, ListStateBadge, NeedsStrip, PickBox, rowMenuGroups, RowActions, TagField, useNeeds } from "./MemoryListParts";
import { agoWord, COLUMNS, dayWord, filterRows, isFiltered, noView, parseSearch, QUICK, quickWords, sortRows, stateOf, STATES, withTag, type QuickKey, type SortKey, type StateWord, type View } from "./memoryListModel";
import { ProjectLogButton } from "./ProjectLog";
import { AskToMaintain, decidersOf, HeldLine, NoMaintainerBar, RequestsLink, useProjectState } from "./ProjectState";
import { MaintainerProposals } from "./ReviewPages";
import { useOpenConflicts } from "./SyncPages";
import { AlertLines, type AlertLine } from "./recordLines";
import { toldPhrase } from "./requestParts";
import { codeOf, hashOf, plural, raiseSaid, refusalOf, useLive, Weight, type ListPreset } from "./memoriesView";
import { holdMarks } from "./searchMarks";
import { ClearFlagDialog, FlagDialog } from "./RequestForms";
import { syncApi, type AccessNoticesApi, type MemoriesApi, type MemoryListRow, type OffersApi, type RequestsApi, type ReviewApi, type SyncApi } from "./respondApi";

export interface ProjectInfo {
  id: number;
  name: string;
  maintainer: boolean;
}

const TYPES = ["user", "feedback", "project", "reference"] as const;
/** A list of this many rows or fewer has no pager. */
const PAGER_FROM = 25;
/** Sorting a column the first time: the numbers and dates start with the biggest, the words with the first. */
const firstDir = (k: SortKey): 1 | -1 => (k === "weight" || k === "changed" || k === "used" ? -1 : 1);

/** Text with the search words marked, drawn as text nodes: a match is a <mark>. */
function Hl({ text, words }: { text: string; words: string[] }): ReactNode {
  if (words.length === 0) return text;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).map((part, i) => (i % 2 ? <mark key={i} className="mm-hit">{part}</mark> : part));
}

export type ListTarget = { global: true } | { global: false; project: ProjectInfo };

type Dialog = { kind: "rename" | "bulk-tag" | "bulk-untag" | "bulk-share" | "bulk-del" } | { kind: "share" | "delete" | "down" | "flag" | "unflag"; id: string };

export function MemoryListPage({ api, access, requests, review, offers, sync = syncApi, target, admin, rev, accessRev, now, indexing = false, onRenamed, preset, lastVisit = null }: { api: MemoriesApi; access: Pick<AccessNoticesApi, "record">; requests?: RequestsApi; review?: ReviewApi; offers?: OffersApi; sync?: SyncApi; target: ListTarget; admin: boolean; rev: number; accessRev: number; now: number; indexing?: boolean; onRenamed?: () => void; preset?: ListPreset; lastVisit?: number | null }) {
  const [q, setQ] = useState(preset?.tag ? `#${preset.tag}` : "");
  const [type, setType] = useState("");
  const [state, setState] = useState<"" | StateWord>(preset?.flagged ? "Flagged" : "");
  const [scope, setScope] = useState<"" | "personal" | "project">("");
  const [by, setBy] = useState<"" | "mine" | "others">("");
  const [quick, setQuick] = useState<QuickKey[]>(preset?.quick ? [preset.quick] : []);
  const [sort, setSort] = useState<SortKey>(preset?.sort ?? "weight");
  const [dir, setDir] = useState<1 | -1>(-1);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [all, setAll] = useState<MemoryListRow[] | null>(null);
  const [hits, setHits] = useState<{ ids: string[]; snippets: Map<string, string>; cursor: string | null } | null>(null);
  const [searchDown, setSearchDown] = useState(false);
  const [err, setErr] = useState("");
  const [actErr, setActErr] = useState("");
  const [alerts, setAlerts] = useState<AlertLine[]>([]);
  const projectId = target.global ? null : target.project.id;
  const name = target.global ? "Global" : target.project.name;
  const parsed = useMemo(() => parseSearch(q), [q]);
  const searching = parsed.words.length > 0 && !indexing && !searchDown;
  // A person who maintains the project and is not an Admin reads its log here; an Admin reads the same lines in Admin > Memories (#1433).
  const logs = !target.global && target.project.maintainer && !admin;
  // What the project says of itself: no maintainer, the person's ask, the requests that wait and the memories flags hold back (#1404).
  const project = useProjectState(requests, projectId, rev);
  const ps = project.state;
  // The memories a sync found in conflict (#1677): their row says Conflict.
  const conflictRows = useOpenConflicts(sync, rev);
  const conflicts = useMemo(() => new Set(conflictRows.keys()), [conflictRows]);

  const loadAll = useCallback(async () => {
    try {
      setAll((await api.listAll({ project: target.global ? "global" : target.project.id })).rows);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api, target]);
  useLive(rev, loadAll, String(projectId));

  const wordsText = parsed.words.join(" ");
  const loadHits = useCallback(async () => {
    if (!searching) return setHits(null);
    try {
      const r = await api.search({ query: wordsText, limit: 50, project: target.global ? "global" : target.project.id, ...(parsed.tags.length ? { tags: parsed.tags } : {}) });
      setHits({ ids: r.rows.map((x) => x.id), snippets: new Map(r.rows.flatMap((x) => (x.snippet ? [[x.id, x.snippet] as const] : []))), cursor: r.cursor });
      setSearchDown(false);
    } catch (e) {
      // While the index is built the search is off and says so; the list still shows everything.
      if (codeOf(e) === "indexing") setSearchDown(true);
      else setErr(refusalOf(e));
      setHits(null);
    }
  }, [api, searching, wordsText, parsed.tags, target]);
  useLive(rev, loadHits, `${projectId}|${wordsText}|${parsed.tags.join()}|${searching}`);

  const loadMore = async () => {
    if (!hits?.cursor) return;
    try {
      const r = await api.search({ query: wordsText, limit: 50, cursor: hits.cursor, project: target.global ? "global" : target.project.id, ...(parsed.tags.length ? { tags: parsed.tags } : {}) });
      setHits({ ids: [...hits.ids, ...r.rows.map((x) => x.id)], snippets: new Map([...hits.snippets, ...r.rows.flatMap((x) => (x.snippet ? [[x.id, x.snippet] as const] : []))]), cursor: r.cursor });
    } catch (e) {
      setErr(refusalOf(e));
    }
  };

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

  const rowsAll = all ?? [];
  // While the search is off (the index is built) the words filter nothing, and the line says when it is back.
  const words = searching ? parsed.words : [];
  const view: View = { ...noView, words, tags: parsed.tags, type, state, scope: target.global ? "" : scope, by: target.global ? "" : by, quick };
  const filtered = isFiltered(view);
  const found = useMemo(() => {
    const base = searching ? (hits ? rowsAll.filter((m) => hits.ids.includes(m.id)) : []) : rowsAll;
    return sortRows(filterRows(base, view, conflicts, now, lastVisit), sort, dir, conflicts, now);
    // `view` is built from the states below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsAll, searching, hits, parsed, type, state, scope, by, quick, sort, dir, conflicts, now, target.global, lastVisit]);
  const pages = Math.max(1, Math.ceil(found.length / pageSize));
  const at = Math.min(page, pages);
  const slice = found.slice((at - 1) * pageSize, at * pageSize);
  const tagCounts = useMemo(() => {
    const c = new Map<string, number>();
    for (const m of rowsAll) for (const t of m.tags) c.set(t, (c.get(t) ?? 0) + 1);
    return c;
  }, [rowsAll]);
  const oneTag = parsed.tags.length === 1 ? parsed.tags[0]! : "";
  const maintainers = ps ? decidersOf(ps) : [];

  const reset = <T,>(set: (v: T) => void) => (v: T) => {
    set(v);
    setPage(1);
  };
  const clear = () => {
    setQ("");
    setType("");
    setState("");
    setScope("");
    setBy("");
    setQuick([]);
    setPage(1);
  };
  const sortBy = (k: SortKey) => {
    if (k === sort) setDir((d) => (d === 1 ? -1 : 1));
    else (setSort(k), setDir(firstDir(k)));
    setPage(1);
  };
  const toggleQuick = (k: QuickKey) => reset(setQuick)(quick.includes(k) ? quick.filter((x) => x !== k) : [...quick, k]);

  // The notice stays in the list after this page has gone, and so does its Undo.
  const onPage = useRef(true);
  useEffect(() => {
    onPage.current = true;
    return () => {
      onPage.current = false;
    };
  }, []);

  // What a change from the list says, in the app's lower-right notice, and the list asks again.
  const tell = (s: Said) => {
    const id = `mm-list-${Date.now()}`;
    raiseNotice({
      id,
      severity: "info",
      name: s.title,
      reply: true,
      onClose: () => dropNotice(id),
      body: (
        <>
          <b>{s.title}.</b> {s.text}
        </>
      ),
      actions: s.undo ? (
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            void s.undo!.run().then(() => (dropNotice(id), loadAll()), (e: unknown) => (onPage.current ? setActErr : sayStatus)(refusalOf(e)));
          }}
        >
          {s.undo.label}
        </button>
      ) : s.title.startsWith("Offered") ? (
        <a className="btn sm" href={hashOf({ view: "inbox", sent: true })} onClick={() => dropNotice(id)}>
          See sent offers
        </a>
      ) : undefined,
    });
    setActErr("");
    setPicked(new Set());
    void loadAll();
  };
  const closeDialog = () => setDialog(null);
  const done = (s: Said) => {
    setDialog(null);
    tell(s);
  };
  const byId = (id: string) => rowsAll.find((m) => m.id === id);
  const chosen = rowsAll.filter((m) => picked.has(m.id));

  const choose = async (m: MemoryListRow, act: string) => {
    setActErr("");
    try {
      if (act === "open" || act === "edit") window.location.hash = hashOf({ view: "memory", id: m.id });
      else if (act === "pin") {
        await api.pin(m.id, !m.pinned);
        tell({ title: m.pinned ? "Unpinned" : "Pinned", text: m.pinned ? `${m.name} no longer leads your lists, and is no longer written to folders that sync pinned only.` : `${m.name} leads your lists, and is written to folders that sync pinned only.` });
      } else if (act === "check") {
        await api.checked(m.id);
        tell({ title: "Marked as checked", text: `${m.name} is confirmed as still true today.` });
      } else if (act === "up") {
        await api.vote(m.id, "up");
        tell({ title: "Voted up", text: "It moves up in searches." });
      } else if (act === "copy") {
        await api.copy(m.id);
        tell({ title: "Copied to your memories", text: `Your own personal copy of ${m.name} is in ${name}. ${m.writtenByName}'s later changes do not reach it.` });
      } else setDialog({ kind: act as "share" | "delete" | "down" | "flag" | "unflag", id: m.id });
    } catch (e) {
      setActErr(refusalOf(e));
    }
  };

  const needs = useNeeds({ projectId, memoryIds: useMemo(() => new Set(rowsAll.map((m) => m.id)), [rowsAll]), pending: ps?.you.canDecide ? ps.requests.pending : 0, rev, sync, ...(offers ? { offers } : {}), ...(review ? { review } : {}) });
  const allOnPage = slice.length > 0 && slice.every((m) => picked.has(m.id));
  const matchLine = () => {
    const tagsText = parsed.tags.length > 0 && (
      <>
        , tagged{" "}
        {parsed.tags.map((t, i) => (
          <span key={t}>
            {i > 0 && " and "}
            <span className="chip mm-tag mm-on">{t}</span>
          </span>
        ))}
      </>
    );
    const wordsPart = words.length > 0 && (
      <>
        {parsed.tags.length > 0 ? " and" : ""} with{" "}
        {words.map((w, i) => (
          <span key={w + i}>
            {i > 0 && " and "}“<mark className="mm-hit">{w}</mark>”
          </span>
        ))}
      </>
    );
    return (
      <>
        {found.length} of {rowsAll.length} memories match{tagsText}
        {wordsPart}
        {quick.map((k) => `, ${quickWords({ ...noView, quick: [k] })[0]}`).join("")}.
      </>
    );
  };

  return (
    <>
      <PageHeader
        title={name}
        lead={target.global ? "Your own preferences, which your agents use in every project. Only you and your agents see them." : `What your agents remember in ${name}, and the project memories its members read. Open a memory to read it, fix it, share it or delete it.`}
        actions={
          !target.global || logs || ps ? (
            <div className="row2">
              {ps && <RequestsLink state={ps} />}
              {logs && <ProjectLogButton onOpen={() => (window.location.hash = hashOf({ view: "projectLog", id: projectId! }))} />}
              {!target.global && (
                <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setDialog({ kind: "rename" })}>
                  Rename project
                </button>
              )}
            </div>
          ) : undefined
        }
      />
      {!target.global && <NeedsStrip projectId={target.project.id} name={name} needs={needs} />}
      {ps && <NoMaintainerBar state={ps} />}
      {ps && requests && (
        <div className="mm-askline">
          {/* The same card the memory's page raises: the sentence without its stop is the title. */}
          <AskToMaintain api={requests} state={ps} onChanged={project.set} onSaid={(t) => raiseSaid({ id: "memory-ask", title: t.replace(/\.$/, ""), text: "" })} />
        </div>
      )}
      {review && !target.global && target.project.maintainer && <MaintainerProposals api={review} projectId={target.project.id} projectName={target.project.name} rev={rev} />}
      {logs && alerts.length > 0 && <AlertLines alerts={alerts} project={() => `${name}: a join, read and leave`} />}
      <Panel>
        <div className="mm-listbox">
        <div className="tool">
          <div className="f grow mm-search">
            <label htmlFor="mm-q">Search</label>
            <input id="mm-q" className="field" type="search" value={q} disabled={indexing} onChange={(e) => reset(setQ)(e.target.value)} placeholder="Words, or #tag for one tag" aria-describedby="mm-q-help" />
          </div>
          <PickBox
            id="mm-tag"
            label="Tag"
            placeholder="All"
            one="tag"
            many="tags"
            shown={oneTag}
            value={oneTag}
            items={[{ value: "", name: "All tags", sub: "No tag filter", pin: true }, ...[...tagCounts].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => ({ value: t, name: t, sub: plural(n, "memory", "memories") }))]}
            none={(x) => `No tag matches “${x}”.`}
            onPick={(t) => reset(setQ)(withTag(q, t))}
          />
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
          <div className="f">
            <label htmlFor="mm-state">State</label>
            <select id="mm-state" className="field" value={state} onChange={(e) => reset(setState)(e.target.value as "" | StateWord)}>
              <option value="">All</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          {!target.global && (
            <>
              <div className="f">
                <label htmlFor="mm-scope">Scope</label>
                <select id="mm-scope" className="field" value={scope} onChange={(e) => reset(setScope)(e.target.value as "" | "personal" | "project")}>
                  <option value="">All</option>
                  <option value="personal">Personal</option>
                  <option value="project">Project memory</option>
                </select>
              </div>
              <div className="f">
                <label htmlFor="mm-by">Written by</label>
                <select id="mm-by" className="field" value={by} onChange={(e) => reset(setBy)(e.target.value as "" | "mine" | "others")}>
                  <option value="">Anyone</option>
                  <option value="mine">Mine</option>
                  <option value="others">Others</option>
                </select>
              </div>
            </>
          )}
          <div className="f mm-sortsel">
            <label htmlFor="mm-sort">Sort by</label>
            <select id="mm-sort" className="field" value={sort} onChange={(e) => (setSort(e.target.value as SortKey), setDir(firstDir(e.target.value as SortKey)), setPage(1))}>
              {COLUMNS.map(([k, t]) => (
                <option key={k} value={k}>
                  {k === "name" ? "Title" : t}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="mm-quick" role="group" aria-labelledby="mm-qf-h">
          <span className="mm-flabel" id="mm-qf-h">
            Quick filters
          </span>
          {QUICK.map((x) => (
            <button key={x.key} type="button" className="btn sm" aria-pressed={quick.includes(x.key)} onClick={() => toggleQuick(x.key)}>
              {x.label} <span className="mm-qn">{rowsAll.filter((m) => x.test(m, now, lastVisit)).length}</span>
            </button>
          ))}
        </div>
        <p className="mm-found" role="status" id="mm-q-help">
          {filtered && all && rowsAll.length > 0 ? (
            <>
              <span>{matchLine()}</span>
              <button type="button" className="btn sm" onClick={clear}>
                Clear search and filters
              </button>
            </>
          ) : (
            <span className="hint mm-qhelp">
              {indexing || searchDown ? (
                "Search is back when the index is rebuilt."
              ) : (
                <>
                  Search looks in the title, description, text and tags. <code>#testing</code> finds the tag testing only, and words and tags can be mixed.
                </>
              )}
            </span>
          )}
        </p>
        {actErr && (
          <div className="errbox" role="alert">
            {actErr}
          </div>
        )}
        {err && !all ? (
          <div className="errbox" role="alert">
            {err}
          </div>
        ) : !all ? (
          <p className="hint mm-pad">Loading…</p>
        ) : slice.length === 0 ? (
          <div className="none">
            <b>{rowsAll.length === 0 ? "No memories yet" : "No memory matches"}</b>
            <p className="hint">
              {rowsAll.length === 0
                ? target.global
                  ? "A Global memory is a preference about you. An agent saves one when you ask it to remember something for every project."
                  : "Your agents save memories here once the brain is on for one of your machines, in My reporters."
                : "Clear the search, or set a filter back to All."}
            </p>
            {rowsAll.length > 0 && (
              <div className="row2 mm-gap">
                <button type="button" className="btn sm" onClick={clear}>
                  Clear search and filters
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mm-tbox">
            {picked.size > 0 && (
              <div className="mm-bulk" role="region" aria-label="Selected memories">
                <span className="mm-bulkn" role="status">
                  <b>{picked.size} selected</b>
                  {chosen.filter((m) => m.mine !== true).length > 0 ? `, ${chosen.filter((m) => m.mine !== true).length} of them other people's` : ""}
                </span>
                {(
                  [
                    ["bulk-tag", "Add tags…", "Adds tags to the ones that are yours. Each gets a new version.", ""],
                    ["bulk-untag", "Remove tags…", "Removes tags from the ones that are yours.", ""],
                    ...(target.global ? [] : [["bulk-share", "Share…", "Shares the ones that are yours with the project or one member. You choose, and see which can be shared, before anything happens.", ""]]),
                    ["bulk-del", "Delete…", "Moves the ones that are yours to Recently deleted. You can restore them for 30 days.", " bad"],
                  ] as const
                ).map(([k, label, tip, cls]) => (
                  <Tip key={k} bare text={tip} className="mm-tipw">
                    {(describedBy) => (
                      <button type="button" className={`btn sm${cls}`} aria-haspopup="dialog" aria-describedby={describedBy} onClick={() => setDialog({ kind: k as "bulk-tag" | "bulk-untag" | "bulk-share" | "bulk-del" })}>
                        {label}
                      </button>
                    )}
                  </Tip>
                ))}
                <span className="spacer" />
                <button type="button" className="btn sm" onClick={() => setPicked(new Set())}>
                  Clear selection
                </button>
              </div>
            )}
            <div className="tw2">
              <table className="ptab mm-list mm-fixed mm-lst" data-testid="memory-list">
                <caption className="vh">
                  Memories in {name}, sorted by {COLUMNS.find((c) => c[0] === sort)![1].toLowerCase()}
                </caption>
                <colgroup>
                  <col className="mm-w40" />
                  <col />
                  <col className="mm-w90" />
                  <col className="mm-w140" />
                  <col className="mm-w150" />
                  <col className="mm-w130" />
                  <col className="mm-w100" />
                  <col className="mm-w120" />
                  <col className="mm-w112" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="chk" scope="col">
                      <input
                        type="checkbox"
                        aria-label={`Select all ${slice.length} on this page`}
                        checked={allOnPage}
                        onChange={(e) => setPicked((p) => new Set(e.target.checked ? [...p, ...slice.map((m) => m.id)] : [...p].filter((id) => !slice.some((m) => m.id === id))))}
                      />
                    </th>
                    {COLUMNS.map(([k, t]) => (
                      <th key={k} scope="col" aria-sort={sort === k ? (dir === 1 ? "ascending" : "descending") : "none"}>
                        <button type="button" className="thbtn" onClick={() => sortBy(k)}>
                          {t}
                          <span className="sarrow" aria-hidden="true">
                            {sort === k ? (dir === 1 ? "↑" : "↓") : ""}
                          </span>
                        </button>
                      </th>
                    ))}
                    <th scope="col">
                      <span className="vh">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map((m) => {
                    const own = m.mine === true || (m.mine === undefined && m.kind === "personal");
                    const canTag = m.mine === true && m.kind === "personal" && !indexing;
                    const row = byId(m.id) ?? m;
                    return (
                      <tr
                        key={m.id}
                        data-row={m.id}
                        className={picked.has(m.id) ? "mm-sel" : undefined}
                        onContextMenu={(e) => {
                          if ((e.target as HTMLElement).closest("input, textarea, a, .mm-tagbox")) return;
                          e.preventDefault();
                          const det = e.currentTarget.querySelector("details");
                          if (det && !det.open) det.querySelector("summary")?.click();
                        }}
                      >
                        <td className="chk">
                          <input
                            type="checkbox"
                            aria-label={`Select ${m.name}`}
                            checked={picked.has(m.id)}
                            onChange={(e) => setPicked((p) => new Set(e.target.checked ? [...p, m.id] : [...p].filter((id) => id !== m.id)))}
                          />
                        </td>
                        <td className="name">
                          <div className="mm-cell">
                            <span className="mm-titleline">
                              {m.pinned && (
                                <span className="mm-pin" title="Pinned">
                                  <IconPin />
                                  <span className="vh">Pinned: </span>
                                </span>
                              )}
                              <a className="mm-open" href={hashOf({ view: "memory", id: m.id })} onClick={() => holdMarks(m.id, words)}>
                                <Hl text={m.name} words={words} />
                              </a>
                              {m.mine !== true && m.kind === "project" && <span className="hint mm-by">by {m.writtenByName}</span>}
                              {m.mine === false && m.kind === "personal" && <span className="hint mm-by">by {m.writtenByName}</span>}
                              {m.adminReading === true && (
                                <span className="badge bad" data-testid="admin-reading">
                                  <IconX />
                                  An Admin is reading it
                                </span>
                              )}
                            </span>
                            <span className="mm-desc">
                              <Hl text={m.description} words={words} />
                            </span>
                            {hits?.snippets.get(m.id) && (
                              <span className="hint mm-snip">
                                In the text: <Hl text={hits.snippets.get(m.id)!} words={words} />
                              </span>
                            )}
                            <span className="mm-rowtags">
                              <TagField
                                ctx={`row:${m.id}`}
                                tags={m.tags}
                                label={m.name}
                                canEdit={canTag}
                                counts={tagCounts}
                                hit={(t) => parsed.tags.includes(t) || words.some((w) => t.includes(w.toLowerCase()))}
                                onFilter={(t) => reset(setQ)(withTag(q, t))}
                                onSave={async (tags) => {
                                  await api.edit(m.id, { version: m.version ?? "", tags });
                                  tell({ title: "Tags saved", text: `${m.name}: ${tags.length ? tags.join(", ") : "no tags"}. That is a new version${m.kind === "project" ? ", and members see it now" : ""}.` });
                                }}
                              />
                            </span>
                          </div>
                        </td>
                        <td className="mm-c" data-l="Type">
                          <Hl text={m.type} words={words} />
                        </td>
                        <td className="mm-c" data-l="Scope">
                          <ListScopeBadge kind={m.kind} global={target.global} />
                        </td>
                        <td className="mm-c" data-l="State">
                          <ListStateBadge word={stateOf(m, conflicts.has(m.id), now)} row={m} />
                        </td>
                        <td className="mm-c" data-l="Weight">
                          <Weight w={m.weight} />
                        </td>
                        <td className="mm-c muted" data-l="Changed">
                          <time dateTime={new Date(m.updatedAt).toISOString()}>{dayWord(m.updatedAt)}</time>
                        </td>
                        <td className="mm-c muted" data-l="Last used">
                          {agoWord(m.lastUsed, now)}
                        </td>
                        <td className="n mm-c">
                          <RowActions name={m.name} groups={rowMenuGroups({ own, pinned: m.pinned, global: target.global, project: m.kind === "project", ...(m.myFlag ? { myFlag: true } : {}) })} onChoose={(act) => void choose(row, act)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {searching && hits?.cursor && (
              <div className="mm-acts">
                <button type="button" className="btn" onClick={() => void loadMore()}>
                  Show more
                </button>
              </div>
            )}
            {found.length > PAGER_FROM && <Pager id="mm-pager" page={at} pageSize={pageSize} total={found.length} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
          </div>
        )}
        </div>
        {ps && !ps.you.maintainer && <HeldLine held={ps.held} />}
      </Panel>
      {dialog?.kind === "rename" && !target.global && (
        <RenameDialog
          api={api}
          project={target.project}
          onClose={closeDialog}
          onDone={(n) => {
            closeDialog();
            tell({ title: "Renamed", text: `${n} is the project's name now. Everyone in the project sees it.` });
            onRenamed?.();
          }}
        />
      )}
      {dialog?.kind === "bulk-tag" && <BulkTagDialog api={api} rows={chosen} counts={tagCounts} global={target.global} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "bulk-untag" && <BulkUntagDialog api={api} rows={chosen} global={target.global} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "bulk-share" && !target.global && <ShareDialog requests={requests} offers={offers} rows={chosen} project={target.project} global={false} title="Share the selected memories" onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "bulk-del" && <DeleteDialog api={api} rows={chosen} now={now} title={`Delete ${plural(chosen.filter((m) => m.mine === true).length, "memory", "memories")}?`} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "share" && !target.global && byId(dialog.id) && <ShareDialog requests={requests} offers={offers} rows={[byId(dialog.id)!]} project={target.project} global={false} title={`Share ${byId(dialog.id)!.name}`} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "delete" && byId(dialog.id) && <DeleteDialog api={api} rows={[byId(dialog.id)!]} now={now} title={`Delete ${byId(dialog.id)!.name}?`} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "down" && byId(dialog.id) && <VoteDownDialog api={api} row={byId(dialog.id)!} onClose={closeDialog} onDone={done} />}
      {dialog?.kind === "flag" && byId(dialog.id) && (
        <FlagDialog
          memories={api}
          memory={{ id: dialog.id, name: byId(dialog.id)!.name }}
          told={toldPhrase(maintainers, ps?.noMaintainer)}
          limit={ps?.limits.flagsToHide}
          onClose={closeDialog}
          onDone={(words) => done({ title: "Flagged", text: words })}
        />
      )}
      {dialog?.kind === "unflag" && byId(dialog.id) && <ClearFlagDialog memories={api} memory={{ id: dialog.id, name: byId(dialog.id)!.name }} all={false} onClose={closeDialog} onDone={done} />}
    </>
  );
}
