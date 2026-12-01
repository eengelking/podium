// The list dialog of Admin's count buttons (#1390): the console's modal at one height, with what adds to the list and a search above
// the part that scrolls, then the Admin pager, a status line and Done.
import { useEffect, useState, type ReactNode, type Ref } from "react";
import { Modal } from "../components/Modal";
import { query, type Sorting } from "./adminApi";
import { Pager } from "./Pager";

/** The search, sort and page of a dialog's list. The search runs a moment after typing stops, from page one. */
export function useDialogList(sort: string) {
  const [find, setFind] = useState("");
  const [q, setQ] = useState("");
  const [by, setBy] = useState<Sorting>({ sort, dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  useEffect(() => {
    if (find === q) return;
    const t = setTimeout(() => {
      setQ(find);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [find, q]);
  return {
    find,
    setFind,
    q,
    by,
    page,
    pageSize,
    setPage,
    onSort: (next: Sorting) => {
      setBy(next);
      setPage(1);
    },
    onSize: (n: number) => {
      setPageSize(n);
      setPage(1);
    },
    params: () => query({ q, sort: by.sort, dir: by.dir, page, pageSize }),
  };
}
export type DialogList = ReturnType<typeof useDialogList>;

/** Goes back a page when the last row of the last page has gone. */
export function useLastPage(list: DialogList, data: { total: number; page: number; rows: unknown[] } | null) {
  const { setPage } = list;
  useEffect(() => {
    if (data && data.rows.length === 0 && data.total > 0 && data.page > 1) setPage(data.page - 1);
  }, [data, setPage]);
}

export function Finder({ label, placeholder, list }: { label: string; placeholder: string; list: { find: string; setFind: (v: string) => void } }) {
  return (
    <div className="tool">
      <div className="f grow">
        <label htmlFor="dlg-find">{label}</label>
        <input id="dlg-find" className="field" type="search" placeholder={placeholder} value={list.find} onChange={(e) => list.setFind(e.target.value)} />
      </div>
    </div>
  );
}

export function ListDialog(props: {
  title: ReactNode;
  sub?: ReactNode;
  onClose: () => void;
  onEscape?: () => boolean;
  /** What stays above the part that scrolls. */
  top?: ReactNode;
  /** The pager under the list; left off when the list has no rows. */
  pager?: { total: number; page: number; pageSize: number; onPage: (n: number) => void; onSize: (n: number) => void } | null;
  note?: string;
  /** Nothing to list, so the dialog is as tall as its words. */
  bare?: boolean;
  /** The Done button, for a caller that moves the focus to it. */
  doneRef?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}) {
  return (
    <Modal titleId="adminListTitle" title={props.title} sub={props.sub} onClose={props.onClose} onEscape={props.onEscape} className={`sm sg-adm sg-dlg mm-pop${props.bare ? " sg-bare" : ""}`}>
      <div className="sg-top">{props.top}</div>
      <div className="sbody sg-list scroll" tabIndex={0} role="region" aria-label="The list" /* NOSONAR S6845: a focusable scroll region, by design */>
        {props.children}
      </div>
      {props.pager && props.pager.total > 0 && <Pager id="admin-dlg" {...props.pager} />}
      <div className="sfoot">
        <span className="grow" role="status">
          {props.note}
        </span>
        <button ref={props.doneRef} type="button" className="btn pri" data-done onClick={props.onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
