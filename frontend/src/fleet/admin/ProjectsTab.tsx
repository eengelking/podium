// Admin > Memory projects (#1396, mockup/podium-admin-memories.html): the projects Podium has found by repository name, a way to add one for a directory with no remote,
// and one project's setup. A project's name and counts are not private, and nothing on these pages shows a memory.
import { useEffect, useState, type FormEvent } from "react";
import { query, type AdminApi, type Paged, type Sorting } from "./adminApi";
import { Pager } from "./Pager";
import { PageHeader, Panel, Section } from "./Page";
import { ProjectMemoriesPage } from "./ProjectMemories";
import { ProjectPage } from "./ProjectPage";
import { NAME_PATTERN, NAME_RULE, NAME_WORDS, PROJECTS_LEAD, failWords, fewNames } from "./projectsApi";
import type { ProjectListRow } from "./projectsApi";
import { SortTh } from "./SortTh";
import { lockOn401, useList } from "./useList";

/** The columns that sort, in the order of the headings, with how each reads in the Sort by select that stands in for the headings where the table is stacked. */
const SORTS: { k: string; label: string; num: boolean }[] = [
  { k: "name", label: "Project", num: false },
  { k: "groups", label: "Groups", num: false },
  { k: "maintainers", label: "Maintainers", num: false },
  { k: "memories", label: "Memories", num: true },
  { k: "requests", label: "Requests", num: true },
];
const sortOptions = SORTS.flatMap((c) => {
  const first = c.num ? "desc" : "asc";
  const second = first === "asc" ? "desc" : "asc";
  const word = (d: string) => (c.num ? (d === "asc" ? "least first" : "most first") : d === "asc" ? "A to Z" : "Z to A");
  return [first, second].map((d) => ({ value: `${c.k}:${d}`, text: `${c.label}, ${word(d)}` }));
});

export interface ProjectPaging {
  page: number;
  pageSize: number;
  sort: string;
  dir: Sorting["dir"];
}

export function ProjectsTab(props: ProjectPaging & { api: AdminApi; onPaging: (p: Partial<ProjectPaging>) => void; onCount: (n: number) => void; onLocked: () => void }) {
  const { api, page, pageSize, sort, dir, onCount, onLocked } = props;
  const [openId, setOpenId] = useState<number | null>(null);
  // A project whose memories or log are open (#1403): a read the project page asked for.
  const [reading, setReading] = useState<{ id: number; name: string; start: "memories" | "log" } | null>(null);
  const [name, setName] = useState("");
  const [err, setErr] = useState("");
  const list = useList<Paged<ProjectListRow>>(api, `/brain/projects${query({ page, pageSize, sort, dir })}`, onLocked);
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined) onCount(total);
  }, [total, onCount]);

  if (reading) return <ProjectMemoriesPage api={api} project={reading} start={reading.start} onBack={() => setReading(null)} onLocked={onLocked} />;
  if (openId !== null) return <ProjectPage api={api} id={openId} onBack={() => setOpenId(null)} onRead={(start, name) => setReading({ id: openId, name, start })} onChanged={list.reload} onLocked={onLocked} />;

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!NAME_PATTERN.test(n)) return setErr(NAME_WORDS);
    try {
      await api("POST", "/brain/projects", { name: n });
      setName("");
      setErr("");
      list.reload();
    } catch (e2) {
      if (!lockOn401(e2, onLocked)) setErr(failWords(e2, "add the project"));
    }
  };
  const rows = list.data?.rows ?? [];
  const by: Sorting = { sort, dir };
  const onSort = (next: Sorting) => props.onPaging({ ...next, page: 1 });
  return (
    <>
      <PageHeader title="Memory projects" lead={PROJECTS_LEAD} />
      <Section id="project-new-h" title="Add a project" help="A project appears on its own when a session reports its repository. Add one here for a directory with no git remote, or to set it up first.">
        <Panel>
          <form className="tool alone" onSubmit={(e) => void create(e)} autoComplete="off">
            <div className="f grow">
              <label htmlFor="project-new">Repository name</label>
              <input id="project-new" className="field" maxLength={60} placeholder="For example shop-web" aria-describedby={err ? "project-new-e" : "project-new-h2"} aria-invalid={err ? true : undefined} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <button type="submit" className="btn pri" data-testid="project-add">
              Add project
            </button>
          </form>
          {err ? (
            <div className="err" role="alert" id="project-new-e">
              {err}
            </div>
          ) : (
            <div className="pm-note">
              <p className="hint" id="project-new-h2">
                {NAME_RULE}
              </p>
            </div>
          )}
        </Panel>
      </Section>
      <Section id="project-list-h" title="Projects" help="A project's name and its counts are not private. Its memories are: if you are not a member, opening them tells the maintainers.">
        <Panel>
          {list.error && (
            <div className="err" role="alert">
              Could not load projects ({list.error}).
            </div>
          )}
          {list.data && rows.length === 0 ? (
            <div className="none" data-testid="projects-empty">
              <b>No projects yet</b>
              <p className="hint">A project appears here when a session in a git repository reports to this Podium, or when you add one above.</p>
            </div>
          ) : (
            list.data && (
              <div className="mm-tbox">
                <div className="tool mm-sortsel">
                  <div className="f">
                    <label htmlFor="project-sort">Sort by</label>
                    <select id="project-sort" className="field" value={`${sort}:${dir}`} onChange={(e) => onSort({ sort: e.target.value.split(":")[0]!, dir: e.target.value.endsWith(":asc") ? "asc" : "desc" })}>
                      {sortOptions.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.text}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="tw2">
                  <table className="ptab mm-list mm-fixed" aria-label="Memory projects" data-testid="projects-table">
                    <colgroup>
                      <col />
                      <col />
                      <col />
                      <col className="sg-c-num" />
                      <col className="sg-c-num" />
                      <col className="mm-w190" />
                    </colgroup>
                    <thead>
                      <tr>
                        <SortTh label="Project" k="name" by={by} onSort={onSort} />
                        <SortTh label="Groups" k="groups" by={by} onSort={onSort} />
                        <SortTh label="Maintainers" k="maintainers" by={by} onSort={onSort} />
                        <SortTh label="Memories" k="memories" by={by} onSort={onSort} num />
                        <SortTh label="Requests" k="requests" by={by} onSort={onSort} num />
                        <th scope="col">
                          <span className="vh">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((p) => (
                        <tr key={p.id}>
                          <td className="name">
                            <div className="mm-cell">
                              <span className="mm-titleline">
                                <button type="button" className="mm-open" data-testid={`project-open-${p.name}`} onClick={() => setOpenId(p.id)}>
                                  {p.name}
                                </button>
                                {p.viewerMember && <span className="chip">You are a member</span>}
                              </span>
                              <span className="mm-desc">
                                {p.names.map((r, i) => (
                                  <span key={r}>
                                    {i > 0 && ", "}
                                    <span className="mono">{r}</span>
                                  </span>
                                ))}
                              </span>
                            </div>
                          </td>
                          <td className="mm-c" data-l="Groups">
                            {p.groupCount ? fewNames(p.groupNames) : <span className="hint">None, so no members</span>}
                          </td>
                          <td className="mm-c" data-l="Maintainers">
                            {p.maintainerCount ? (
                              fewNames(p.maintainerNames)
                            ) : (
                              <span className="badge serious">
                                <span className="dot" aria-hidden="true" />
                                No maintainer
                              </span>
                            )}
                          </td>
                          <td className="mm-c mm-num" data-l="Memories">
                            <span className="mono">{p.kept}</span>
                          </td>
                          <td className="mm-c mm-num" data-l="Requests">
                            <span className="mono">{p.requests}</span>
                          </td>
                          <td className="n mm-c">
                            <div className="acts">
                              <button type="button" className="btn sm" aria-label={`Manage ${p.name}`} data-testid={`project-manage-${p.name}`} onClick={() => setOpenId(p.id)}>
                                Manage
                              </button>
                              <button type="button" className="btn sm" aria-label={`Open ${p.name}'s memories`} aria-haspopup={p.viewerMember ? undefined : "dialog"} data-testid={`project-memories-${p.name}`} onClick={() => setReading({ id: p.id, name: p.name, start: "memories" })}>
                                Memories
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          )}
          {list.data && list.data.total > 0 && <Pager id="admin-projects" page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={(n) => props.onPaging({ page: n })} onSize={(n) => props.onPaging({ pageSize: n, page: 1 })} />}
        </Panel>
      </Section>
    </>
  );
}
