// The table of memories an Admin reads, one shape for a person's list and a project's (#1403, mockup/podium-admin-memories.html "memories" and "one person's memories"). A row says what the memory is called and
// describes, never its text. Sorting is by a date or by state only for a person's list: there is no search or filter over another person's memories, and no weight sort unless the Admin is a member of the project.
// The Actions menu offers Open, Delete and Purge, and no edit.
import "../myMemories.css";
import { dayOf, StateBadge } from "../memoriesView";
import type { ListedMemory } from "./brainAdmin";
import { RowMenu, type MenuGroup } from "./RowMenu";
import { SortTh } from "./SortTh";
import type { Sorting } from "./adminApi";

export type MemoryAction = "open" | "delete" | "purge";

/** One sort offered where the headings are stacked: its value (`sort:dir`) and how it reads. */
export interface SortChoice {
  value: string;
  text: string;
}

export function MemoryTable(props: {
  caption: string;
  rows: ListedMemory[];
  /** A person's list names each memory's project; a project's names who wrote it, and a member sees the weight. */
  kind: "person" | "project";
  member?: boolean;
  by: Sorting;
  /** The sorts the heads and the Sort by choice offer: the ones the server takes for this list. */
  sorts: SortChoice[];
  sortable: ReadonlySet<string>;
  onSort: (next: Sorting) => void;
  onAct: (m: ListedMemory, act: MemoryAction) => void;
}) {
  const { rows, kind, member, by } = props;
  const th = (label: string, k: string, num?: boolean) => (props.sortable.has(k) ? <SortTh key={k} label={label} k={k} by={by} onSort={props.onSort} num={num} /> : (
    <th key={k} scope="col" className={num ? "mm-num" : undefined}>
      {label}
    </th>
  ));
  const menu = (m: ListedMemory): MenuGroup[] => [
    { heading: "This memory", items: [{ label: "Open", act: "open" }] },
    { heading: "Remove", items: [...(m.state === "trashed" ? [] : [{ label: "Delete…", act: "delete", danger: true }]), { label: "Purge: exposed secret…", act: "purge", danger: true }] },
  ];
  return (
    <div className="mm-tbox">
      <div className="tool mm-sortsel">
        <div className="f">
          <label htmlFor={`sort-${kind}`}>Sort by</label>
          <select id={`sort-${kind}`} className="field" value={`${by.sort}:${by.dir}`} onChange={(e) => props.onSort({ sort: e.target.value.split(":")[0]!, dir: e.target.value.endsWith(":asc") ? "asc" : "desc" })}>
            {props.sorts.map((o) => (
              <option key={o.value} value={o.value}>
                {o.text}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="tw2">
        <table className="ptab mm-list mm-fixed" aria-label={props.caption} data-testid="memory-table">
          <thead>
            <tr>
              <th scope="col">Memory</th>
              {kind === "person" && <th scope="col">Project</th>}
              <th scope="col">Type</th>
              {th("State", "state")}
              {kind === "project" && member && th("Weight", "weight", true)}
              {th("Changed", "changed")}
              <th scope="col">
                <span className="vh">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.id}>
                <td className="name">
                  <div className="mm-cell">
                    <span className="mm-titleline">
                      <button type="button" className="mm-open" data-testid={`memory-open-${m.id}`} onClick={() => props.onAct(m, "open")}>
                        {m.name}
                      </button>
                    </span>
                    <span className="mm-desc">{m.description}</span>
                    {m.trashReason && <span className="mm-desc">Reason: {m.trashReason}</span>}
                    {m.tags.length > 0 && (
                      <span className="mm-rowtags">
                        {m.tags.map((t) => (
                          <span key={t} className="chip mm-tag">
                            {t}
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                </td>
                {kind === "person" && (
                  <td className="mm-c" data-l="Project">
                    {m.project?.name ?? "Global"}
                  </td>
                )}
                <td className="mm-c" data-l="Type">
                  {m.type}
                </td>
                <td className="mm-c" data-l="State">
                  <StateBadge state={m.state as "active" | "flagged" | "trashed"} flaggers={kind === "project" && member && m.flaggedBy ? m.flaggedBy.length : undefined} flaggedBy={kind === "project" && member ? m.flaggedBy : undefined} />
                </td>
                {kind === "project" && member && (
                  <td className="mm-c mm-num" data-l="Weight">
                    {m.weight !== undefined ? m.weight.toFixed(1) : ""}
                  </td>
                )}
                <td className="mm-c muted" data-l="Changed">
                  <time dateTime={new Date(m.updatedAt).toISOString()}>{dayOf(m.updatedAt)}</time>
                </td>
                <td className="mm-c">
                  <div className="acts">
                    <RowMenu label={`Actions for ${m.name}`} groups={menu(m)} onChoose={(a) => props.onAct(m, a as MemoryAction)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
