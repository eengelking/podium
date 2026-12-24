// The groups picked under Create user (#1390): one row of chips that never wraps, as many whole chips as fit and one button for the
// rest, which opens the list dialog where any of them can be removed.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GroupPick, Sorting } from "./adminApi";
import { fitRow, groupsWord, plural } from "./groupWords";
import { Finder, ListDialog } from "./ListDialog";
import { SortTh } from "./SortTh";

const X = (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M2 2l8 8M10 2l-8 8" />
  </svg>
);

/**
 * `focusAfter` names the chip that takes the focus once the row has been fitted again: the one after the removed chip, then the one
 * before it. `onFocused` is told when it has been used.
 */
export function PickedChips(props: { groups: GroupPick[]; onRemove: (index: number) => void; onShowAll: () => void; focusAfter: number | null; onFocused: () => void }) {
  const { groups, focusAfter, onFocused } = props;
  const line = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const key = groups.map((g) => g.id).join(",");
  const [width, setWidth] = useState(0);
  // The row is first drawn whole and measured, then drawn as it fits, before the browser paints either.
  const [fit, setFit] = useState<{ key: string; width: number; chips: number; more: string | null } | null>(null);
  const fitted = fit && fit.key === key && fit.width === width ? fit : null;

  useEffect(() => {
    const form = line.current!.closest<HTMLElement>(".sg-create");
    if (!form) return;
    // The fit is done again when the room changes, and once the page's fonts are in.
    const measure = () => setWidth(Math.round(form.getBoundingClientRect().width));
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    watch?.observe(form);
    let live = true;
    void document.fonts?.ready.then(() => live && setFit(null));
    return () => {
      live = false;
      watch?.disconnect();
      form.classList.remove("sg-stacked");
    };
  }, []);

  useLayoutEffect(() => {
    if (fitted) return;
    const el = row.current!;
    const form = el.closest<HTMLElement>(".sg-create");
    const [name, pick] = form ? [...form.querySelectorAll<HTMLElement>(":scope > .f")] : [];
    const button = form?.querySelector<HTMLElement>(":scope > button[type=submit]");
    let room = el.getBoundingClientRect().width;
    if (form && name && pick && button) {
      // Has the button dropped to a line of its own under the Groups field? Then the row sits between the two.
      form.classList.remove("sg-stacked");
      const a = name.getBoundingClientRect();
      const b = pick.getBoundingClientRect();
      form.classList.toggle("sg-stacked", b.height > 0 && button.getBoundingClientRect().top >= b.bottom);
      // The row is as wide as the two fields above it, from the left of Name to the right of Groups.
      el.style.width = `${Math.max(a.right, b.right) - Math.min(a.left, b.left)}px`;
      room = el.getBoundingClientRect().width;
    }
    const widths = [...el.children].map((c) => c.getBoundingClientRect().width);
    const more = widths.pop()!;
    setFit({ key, width, ...fitRow(widths, room, more) });
  }, [fitted, key, width]);

  // A name is cut, with a title, only when it cannot fit the row alone.
  useLayoutEffect(() => {
    for (const c of row.current!.querySelectorAll<HTMLElement>(".sg-chipname")) {
      if (c.scrollWidth > c.clientWidth) c.title = c.textContent!;
      else c.removeAttribute("title");
    }
  });

  useEffect(() => {
    if (focusAfter === null || !fitted) return;
    const xs = row.current!.querySelectorAll<HTMLElement>(".mm-tagx");
    const more = row.current!.querySelector<HTMLElement>(".sg-more");
    const next = focusAfter < groups.length;
    (xs[focusAfter] ?? (next ? more : null) ?? xs[focusAfter - 1] ?? more)?.focus();
    onFocused();
  }, [focusAfter, fitted, groups.length, onFocused]);

  const shown = fitted ? groups.slice(0, fitted.chips) : groups;
  const more = fitted ? fitted.more : `+${groups.length} more`;
  return (
    <div className="sg-chipline" ref={line}>
      <div className="sg-chips" role="group" aria-label="Picked groups" ref={row}>
        {shown.map((g, i) => (
          <span key={g.id} className="chip mm-tag mm-edit sg-chip">
            <span className="sg-chipname">{g.name}</span>
            <button type="button" className="mm-tagx" aria-label={`Remove ${g.name}`} onClick={() => props.onRemove(i)}>
              {X}
            </button>
          </span>
        ))}
        {more !== null && (
          <button type="button" className="btn sm sg-more" aria-haspopup="dialog" aria-label={`${more}: show all ${plural(groups.length, "picked group", "picked groups")}`} onClick={props.onShowAll}>
            {more}
          </button>
        )}
      </div>
    </div>
  );
}

/** Every picked group in a searchable, sortable, paged list. The list is the browser's own, so nothing is read from the server. */
export function PickedDialog(props: { groups: GroupPick[]; onRemove: (id: number) => void; onClose: () => void }) {
  const { groups } = props;
  const [find, setFind] = useState("");
  const [by, setBy] = useState<Sorting>({ sort: "name", dir: "asc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [note, setNote] = useState("");
  // The row that was removed, so the next one (or the one before) takes the focus.
  const [gone, setGone] = useState<number | null>(null);
  const table = useRef<HTMLTableElement>(null);

  const q = find.trim().toLowerCase();
  const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const found = groups
    .filter((g) => g.name.toLowerCase().includes(q))
    .sort((a, b) => (by.sort === "count" ? a.memberCount - b.memberCount : names.compare(a.name, b.name)) * (by.dir === "asc" ? 1 : -1) || names.compare(a.name, b.name));
  const pages = Math.max(1, Math.ceil(found.length / pageSize));
  const at = Math.min(page, pages);
  const rows = found.slice((at - 1) * pageSize, at * pageSize);

  useEffect(() => {
    if (gone === null) return;
    const left = table.current?.querySelectorAll<HTMLElement>("tbody button") ?? [];
    (left[gone] ?? left[gone - 1] ?? document.querySelector<HTMLElement>(".sg-dlg [data-done]"))?.focus();
    setGone(null);
  }, [gone]);

  const onSort = (next: Sorting) => {
    setBy(next);
    setPage(1);
  };
  return (
    <ListDialog
      title="Groups for the new person"
      sub={groups.length ? `${groupsWord(groups.length)} picked` : "No group picked"}
      onClose={props.onClose}
      bare={!groups.length}
      note={note || "They are added when you create the user."}
      pager={
        found.length > 0
          ? {
              total: found.length,
              page: at,
              pageSize,
              onPage: setPage,
              onSize: (n) => {
                setPageSize(n);
                setPage(1);
              },
            }
          : null
      }
      top={
        groups.length > 0 && (
          <Finder
            label="Search picked groups"
            placeholder="Part of a group name"
            list={{
              find,
              setFind: (v) => {
                setFind(v);
                setPage(1);
              },
            }}
          />
        )
      }
    >
      {!groups.length ? (
        <div className="empty">No group picked. Close this and search to pick one.</div>
      ) : !found.length ? (
        <div className="empty">None of the picked groups matches “{find}”. Clear the search to see them all.</div>
      ) : (
        <table className="ptab sg-fixed sg-dlgt" aria-label="Groups for the new person" ref={table}>
          <colgroup>
            <col />
            <col className="sg-c-num" />
            <col className="sg-c-rm" />
          </colgroup>
          <thead>
            <tr>
              <SortTh label="Group" k="name" by={by} onSort={onSort} />
              <SortTh label="People" k="count" by={by} onSort={onSort} />
              <th scope="col">
                <span className="vh">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((g, i) => (
              <tr key={g.id}>
                <td>
                  <span className="who sg-name" title={g.name}>
                    {g.name}
                    {g.builtIn && <span className="atag">built in</span>}
                  </span>
                </td>
                <td>{g.memberCount}</td>
                <td>
                  <button
                    type="button"
                    className="btn sm"
                    aria-label={`Remove ${g.name}`}
                    onClick={() => {
                      props.onRemove(g.id);
                      setNote(`Removed ${g.name}.`);
                      setGone(i);
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ListDialog>
  );
}
