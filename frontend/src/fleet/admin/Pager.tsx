// A server-driven pager: the count comes from the server's total, and Back and Next ask for another page. A list of 25 rows or fewer, the
// smallest page size, has no pager: the rule is here once, so a caller renders it for any list (#1684).
import { useEffect } from "react";

export const PAGE_SIZES = [25, 50, 100];
const paged = (total: number) => total > PAGE_SIZES[0]!;

/** The count under a list that is not paged, shown by the same rule as the pager. */
export function ShowingAll({ count }: { count: number }) {
  if (!paged(count)) return null;
  return (
    <div className="apager">
      <span className="hint" role="status">
        Showing 1 to {count} of {count}
      </span>
    </div>
  );
}

export function Pager(props: { id: string; page: number; pageSize: number; total: number; onPage: (page: number) => void; onSize: (size: number) => void }) {
  const { id, page, pageSize, total } = props;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  const to = Math.min(total, page * pageSize);
  // A list that shrank to one page under a later one has no pager to leave it with, so it goes back to the first. A total of 0 may only be a list still loading.
  const stranded = total > 0 && !paged(total) && page > 1;
  useEffect(() => {
    if (stranded) props.onPage(1);
  }, [stranded]);
  if (!paged(total)) return null;
  return (
    <div className="apager">
      <span className="hint" role="status">
        Showing {from} to {to} of {total}
      </span>
      <span className="row2">
        <label className="hint" htmlFor={`${id}-size`}>
          Rows per page
        </label>
        <select className="field sm" id={`${id}-size`} value={pageSize} onChange={(e) => props.onSize(Number(e.target.value))}>
          {PAGE_SIZES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        {/* One unit, so a narrow pane never wraps Next onto a line of its own. */}
        <span className="apager-nav">
          <button type="button" className="btn sm" id={`${id}-prev`} disabled={page <= 1} onClick={() => props.onPage(page - 1)}>
            Back
          </button>
          <span className="hint">
            Page {page} of {pages}
          </span>
          <button type="button" className="btn sm" id={`${id}-next`} disabled={page >= pages} onClick={() => props.onPage(page + 1)}>
            Next
          </button>
        </span>
      </span>
    </div>
  );
}
