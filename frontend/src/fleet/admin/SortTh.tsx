// A column heading that sorts the whole list on the server (#1390): a real button, aria-sort on its cell, and an arrow whose room is always there.
import type { Sorting } from "./adminApi";
import { SortArrow } from "./heldColumns";

export function SortTh({ label, k, by, onSort }: { label: string; k: string; by: Sorting; onSort: (next: Sorting) => void }) {
  const on = by.sort === k;
  const up = by.dir === "asc";
  const dir = on ? (up ? 1 : -1) : 0;
  return (
    <th scope="col" aria-sort={on ? (up ? "ascending" : "descending") : "none"}>
      <button type="button" className="thbtn" onClick={() => onSort({ sort: k, dir: on && up ? "desc" : "asc" })}>
        {label}
        <SortArrow dir={dir} />
      </button>
    </th>
  );
}
