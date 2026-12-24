// A column heading that sorts the whole list on the server (#1390): a real button, aria-sort on its cell, and an arrow whose room is always there.
import type { Sorting } from "./adminApi";
import { SortArrow } from "./heldColumns";

export function SortTh({ label, k, by, onSort, num }: { label: string; k: string; by: Sorting; onSort: (next: Sorting) => void; num?: boolean }) {
  const on = by.sort === k;
  const up = by.dir === "asc";
  let dir: 1 | -1 | 0 = 0;
  if (on) dir = up ? 1 : -1;
  const sorted = ({ [-1]: "descending", 0: "none", 1: "ascending" } as const)[dir];
  return (
    <th scope="col" aria-sort={sorted} className={num ? "mm-num" : undefined}>
      <button type="button" className="thbtn" onClick={() => onSort({ sort: k, dir: on && up ? "desc" : "asc" })}>
        {label}
        <SortArrow dir={dir} />
      </button>
    </th>
  );
}
