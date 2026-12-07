// Admin > Archived channels (#1511, mockup/podium-group-channels.html): the group channels an Admin archived by deleting their group, searched by name, sorted and paged, and unarchived after a question.
// A row has names, counts and a time, never a message.
import { useEffect, useRef, useState } from "react";
import { query, type AdminApi, type ArchivedChannelRow, type Paged, type Sorting } from "./adminApi";
import { UnarchiveChannelDialog } from "./GroupDialogs";
import { peopleWord } from "./groupWords";
import { Pager } from "./Pager";
import { Panel, Section } from "./Page";
import { SortTh } from "./SortTh";
import { useList } from "./useList";
import { when } from "./when";

export interface ArchivedPaging {
  page: number;
  pageSize: number;
  q: string;
  sort: string;
  dir: Sorting["dir"];
}

/** The page's lead and the section's help, as the mockup words them. */
export const ARCHIVED_LEAD = "The channels of deleted groups. Each keeps its messages, and no one can post in it. No message text is shown here.";

export function ArchivedChannelsTab(props: ArchivedPaging & { api: AdminApi; onPaging: (p: Partial<ArchivedPaging>) => void; onCount: (n: number) => void; onLocked: () => void }) {
  const { api, page, pageSize, q, sort, dir, onCount, onPaging } = props;
  const [search, setSearch] = useState(q);
  const [open, setOpen] = useState<ArchivedChannelRow | null>(null);
  const [done, setDone] = useState("");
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
    setOpen(row);
  };
  const close = () => {
    setOpen(null);
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
    else searchField.current?.focus();
  };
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
      <Section id="admin-archived-h" title="Archived channels" help="Retention never removes one. Unarchiving one brings it back to Chat, and reading it afterwards asks first and tells its members.">
        {(list.data ? list.data.total > 0 || q !== "" : false) && (
          <Panel>
            <div className="tool alone">
              <div className="f grow">
                <label htmlFor="admin-archived-search">Search by name</label>
                <input ref={searchField} className="field" id="admin-archived-search" type="search" autoComplete="off" spellCheck={false} placeholder="For example design" value={search} onChange={(e) => setSearch(e.target.value)} />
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
                    <SortTh label="People then" k="people" by={by} onSort={onSort} num />
                    <SortTh label="Messages" k="messages" by={by} onSort={onSort} num />
                    <th scope="col" className="gc-c-acts">
                      <span className="vh">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const archived = `${when(r.archivedAt)} by ${r.archivedByName}`;
                    return (
                      <tr key={r.id}>
                        <td title={r.name}>
                          <span className="mono">{r.name}</span>
                        </td>
                        <td title={r.group}>{r.group}</td>
                        <td title={archived}>{archived}</td>
                        <td className="mm-num">{r.people}</td>
                        <td className="mm-num">{r.messages}</td>
                        <td className="gc-c-acts">
                          <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Unarchive ${r.name}`} onClick={() => ask(r)}>
                            Unarchive
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {list.data && list.data.total > 0 && (
            <Pager id="admin-archived" page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => onPaging({ page: n })} onSize={(n) => onPaging({ pageSize: n, page: 1 })} />
          )}
          <span className="vh" role="status">
            {done}
          </span>
        </Panel>
      </Section>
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
