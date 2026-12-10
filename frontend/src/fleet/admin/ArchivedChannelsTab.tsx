// Admin > Archived channels (#1511, mockup/podium-group-channels.html): the group channels an Admin archived by deleting their group, searched by name, sorted and paged, and unarchived after a question.
// A row has names, counts and a time, never a message.
import { useEffect, useRef, useState } from "react";
import { AdminError, deleteStep, query, type AdminApi, type ArchivedChannelRow, type DeleteStep, type GroupRow, type Paged, type Sorting } from "./adminApi";
import { isLastApproval, menuOf, RequestStatus } from "./archivedRequest";
import { DeleteChannelDialog, UnarchiveChannelDialog, type DeleteMode } from "./GroupDialogs";
import { peopleWord } from "./groupWords";
import { Pager } from "./Pager";
import { Panel } from "./Page";
import { RowMenu } from "./RowMenu";
import { SortTh } from "./SortTh";
import { useNow } from "../useNow";
import { failText, lockOn401, useList } from "./useList";
import { when } from "./when";

export interface ArchivedPaging {
  page: number;
  pageSize: number;
  q: string;
  sort: string;
  dir: Sorting["dir"];
}

/** The page's lead and the section's help, as the mockup words them. */
export const ARCHIVED_LEAD = "The channels of deleted groups. Each keeps its messages, and no one can post in it. Retention never removes one. Unarchive brings one back to Chat. Delete permanently removes one for good, and every Admin must approve. No message text is shown here.";

export function ArchivedChannelsTab(props: ArchivedPaging & { api: AdminApi; onPaging: (p: Partial<ArchivedPaging>) => void; onCount: (n: number) => void; onLocked: () => void }) {
  const { api, page, pageSize, q, sort, dir, onCount, onPaging } = props;
  const [search, setSearch] = useState(q);
  const [open, setOpen] = useState<ArchivedChannelRow | null>(null);
  const [deleting, setDeleting] = useState<{ row: ArchivedChannelRow; mode: DeleteMode } | null>(null);
  const [done, setDone] = useState("");
  const [failed, setFailed] = useState("");
  // Who this Admin is (null for the admin secret) and how many named Admins there are: the menu and the dialogs depend on both (#1496).
  const session = useList<{ personId?: number | null }>(api, "/session", props.onLocked);
  const groups = useList<Paged<GroupRow>>(api, `/groups${query({ page: 1, pageSize: 25, q: "administrators" })}`, props.onLocked);
  const admins = groups.data ? (groups.data.rows.find((g) => g.builtIn)?.activeCount ?? null) : null;
  const me = session.data ? (session.data.personId ?? null) : null;
  const opener = useRef<Element | null>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const list = useList<Paged<ArchivedChannelRow>>(api, `/archived-channels${query({ page, pageSize, q, sort, dir })}`, props.onLocked);
  // The count beside the menu is every archived channel, so it is set from the unsearched list only.
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined && !q) onCount(total);
  }, [total, q, onCount]);
  // The search runs a moment after typing stops, from page one.
  useEffect(() => {
    if (search === q) return;
    const t = setTimeout(() => onPaging({ q: search, page: 1 }), 250);
    return () => clearTimeout(t);
  }, [search, q, onPaging]);

  const ask = (row: ArchivedChannelRow) => {
    opener.current = document.activeElement;
    setDone("");
    setFailed("");
    setOpen(row);
  };
  // A step with no question: a non-final approval, a refusal and taking a request back act at once, and say what happened in the status line.
  const act = async (row: ArchivedChannelRow, step: DeleteStep) => {
    setDone("");
    setFailed("");
    try {
      const out = await deleteStep(api, row.id, step);
      if ("state" in out && out.state === "expired") setDone(`The request to delete ${row.name} had lapsed after 7 days, so your answer changed nothing. An Admin can ask again.`);
      else if (step === "approve" && "state" in out) setDone(out.state === "deleted" ? `${row.name} was permanently deleted.` : `You approved deleting ${row.name}. ${out.approved} of ${out.of} Admins have approved.`);
      else setDone(step === "refuse" ? `You refused. The request to delete ${row.name} ended and nothing was deleted.` : `You took back the request to delete ${row.name}.`);
    } catch (e) {
      if (lockOn401(e, props.onLocked)) return;
      setFailed(e instanceof AdminError && e.status >= 500 ? `Could not do that (HTTP ${e.status}). Nothing was changed.` : failText(e));
    }
    list.reload();
  };
  const choose = (row: ArchivedChannelRow, what: string) => {
    if (what === "unarchive") return ask(row);
    if (what === "cancel" || what === "refuse" || (what === "approve" && !isLastApproval(row, me))) return void act(row, what as DeleteStep);
    opener.current = document.activeElement;
    setDone("");
    setFailed("");
    setDeleting({ row, mode: what === "approve" ? "last" : admins === 1 ? "single" : "ask" });
  };
  const close = () => {
    setOpen(null);
    setDeleting(null);
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
    else searchField.current?.focus();
  };
  const now = useNow(60_000);
  const rows = list.data?.rows ?? [];
  const by: Sorting = { sort, dir };
  const onSort = (next: Sorting) => onPaging({ ...next, page: 1 });
  const clear = () => {
    setSearch("");
    onPaging({ q: "", page: 1 });
  };
  // Unarchiving the last row of the last page leaves that page empty while the list is not: step back to the new last page.
  const lastPage = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.pageSize)) : 1;
  useEffect(() => {
    if (list.data && list.data.rows.length === 0 && list.data.total > 0 && page > lastPage) onPaging({ page: lastPage });
  }, [list.data, page, lastPage, onPaging]);
  const none = list.data && rows.length === 0 && list.data.total === 0;
  return (
    <>
      <section className="asec" aria-label="Archived channels">
        {(list.data ? list.data.total > 0 || q !== "" : false) && (
          <Panel>
            <div className="tool">
              <div className="f grow inline">
                <label htmlFor="admin-archived-search">Search channels</label>
                <input ref={searchField} className="field" id="admin-archived-search" type="search" autoComplete="off" spellCheck={false} placeholder="Name or group" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
            </div>
          </Panel>
        )}
        <Panel>
          {list.error && (
            <div className="err" role="alert">
              Could not load the archived channels ({list.error}).
            </div>
          )}
          {groups.error && (
            <div className="err" role="alert">
              Could not count the Admins ({groups.error}). Asking for a permanent delete is off until it can.
            </div>
          )}
          {failed && (
            <div className="err" role="alert">
              {failed}
            </div>
          )}
          {none && q === "" && (
            <div className="empty">
              <p>
                <b>No archived channels.</b>
              </p>
              <p className="hint">A group channel is archived when its group is deleted. It appears here, with no message text.</p>
            </div>
          )}
          {none && q !== "" && (
            <div className="empty">
              <p>
                <b>No archived channel matches “{q}”.</b>
              </p>
              <p className="hint">Search by the name it was archived under, or by its group’s name.</p>
              <p>
                <button type="button" className="btn sm" onClick={clear}>
                  Clear search
                </button>
              </p>
            </div>
          )}
          {list.data && rows.length > 0 && (
            <div className="tw2 scroll" tabIndex={0} aria-label="Archived channels" /* NOSONAR S6845: a focusable scroll region, by design */>
              <table className="ptab sg-fixed gc-arch" aria-label="Archived channels">
                <colgroup>
                  <col className="gc-c-name" />
                  <col className="gc-c-orig" />
                  <col className="gc-c-when" />
                  <col className="gc-c-n" />
                  <col className="gc-c-n" />
                  <col className="gc-c-acts" />
                </colgroup>
                <thead>
                  <tr>
                    <SortTh label="Name as archived" k="name" by={by} onSort={onSort} />
                    <SortTh label="Group" k="group" by={by} onSort={onSort} />
                    <SortTh label="Archived" k="at" by={by} onSort={onSort} />
                    <SortTh label="People" k="people" by={by} onSort={onSort} num />
                    <SortTh label="Messages" k="messages" by={by} onSort={onSort} num />
                    <th scope="col" className="gc-c-acts">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    // A group with no channel (#1433) is archived with no name of who did it and no messages: the line says so instead of ending in "by".
                    const by = r.archivedByName ? `by ${r.archivedByName}` : "a group with no channel";
                    const archived = `${when(r.archivedAt)} ${by}`;
                    return (
                      <tr key={r.id}>
                        <td className="name" title={r.name}>
                          <span className="mono">{r.name}</span>
                          <RequestStatus row={r} me={me} now={now} />
                        </td>
                        <td title={r.group}>{r.group}</td>
                        <td className="nw" title={archived}>
                          {when(r.archivedAt)}
                          <span className="hint">{by}</span>
                        </td>
                        <td className="mm-num">{r.people}</td>
                        <td className="mm-num">{r.messages}</td>
                        <td className="gc-c-acts">
                          <RowMenu label={`Actions for ${r.name}`} groups={menuOf(r, { me, admins })} onChoose={(what) => choose(r, what)} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {list.data && list.data.total > 0 && (
            <div className="pm-note">
              <p className="hint">Delete permanently removes the channel’s messages, membership lines, acknowledgements and memberships, and keeps its id and spend history. It needs every Admin to approve and cannot be undone.</p>
            </div>
          )}
          {list.data && list.data.total > 0 && (
            <Pager id="admin-archived" page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => onPaging({ page: n })} onSize={(n) => onPaging({ pageSize: n, page: 1 })} />
          )}
          <span className="vh" role="status">
            {done}
          </span>
        </Panel>
      </section>
      {deleting && (
        <DeleteChannelDialog
          api={api}
          row={deleting.row}
          mode={deleting.mode}
          admins={admins ?? 0}
          onClose={close}
          onLocked={props.onLocked}
          onStale={list.reload}
          onDone={(state, approved, of) => {
            const name = deleting.row.name;
            if (state === "expired") setDone(`The request to delete ${name} had lapsed after 7 days, so your answer changed nothing. An Admin can ask again.`);
            else if (state === "deleted") setDone(`${name} was permanently deleted.`);
            else setDone(deleting.mode === "last" ? `You approved deleting ${name}.` : `You asked to delete ${name}. ${approved} of ${of} Admins have approved.`);
            setDeleting(null);
            opener.current = null;
            list.reload();
            searchField.current?.focus();
          }}
        />
      )}
      {open && (
        <UnarchiveChannelDialog
          api={api}
          row={open}
          onClose={close}
          onLocked={props.onLocked}
          onDone={() => {
            setDone(`${open.group} is unarchived. It is back in Chat with ${peopleWord(open.people)}.`);
            setOpen(null);
            opener.current = null;
            list.reload();
            searchField.current?.focus();
          }}
        />
      )}
    </>
  );
}
