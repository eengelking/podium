// One project in Admin > Memory projects (#1396, mockup/podium-admin-memories.html): its repository names, the groups that make its members, its maintainers and its deletion.
// Nothing here shows a memory or a person's content: it holds names and counts, which are not private.
import { useRef, useState, type FormEvent } from "react";
import { query, type AdminApi, type GroupPick, type Paged } from "./adminApi";
import { groupPickLine, peopleWord } from "./groupWords";
import { NameCell } from "./NameCell";
import { Pager } from "./Pager";
import { PageHeader, Panel, Section } from "./Page";
import { ConfirmDialog, MoveNameDialog, RenameDialog } from "./ProjectDialogs";
import { EMPTY_DELETE_WORDS, REPO_RULE, failWords, fewNames, holdsWords } from "./projectsApi";
import type { ProjectDetail, ProjectGroupRow, ProjectMaintainerRow } from "./projectsApi";
import { SearchPick } from "./SearchPick";
import { lockOn401, useList } from "./useList";

/** The smallest page: a list longer than this gets a filter by name (the mockup's `longList`). */
const LONG = 25;

/** A filter by name above a list that can be long. It stays while something is typed, so a filter that finds nothing can be cleared. */
function ListFilter(props: { id: string; what: string; total: number; value: string; onChange: (v: string) => void }) {
  if (props.total <= LONG && !props.value) return null;
  return (
    <div className="tool">
      <div className="f mm-filter">
        <label htmlFor={props.id}>Filter {props.what}</label>
        <input id={props.id} className="field" type="search" value={props.value} placeholder="Part of a name" autoComplete="off" onChange={(e) => props.onChange(e.target.value)} />
      </div>
      <span className="hint" role="status">
        {props.value ? `${props.total} match` : `${props.total} in all`}
      </span>
    </div>
  );
}

type Ask = { kind: "name"; name: string } | { kind: "group"; group: ProjectGroupRow } | { kind: "maintainer"; who: ProjectMaintainerRow } | { kind: "delete" };
type Open = Ask | { kind: "rename" } | { kind: "move"; name: string };

export function ProjectPage(props: { api: AdminApi; id: number; onBack: () => void; onRead: (what: "memories" | "log", name: string) => void; onChanged: () => void; onLocked: () => void }) {
  const { api, id, onLocked } = props;
  const project = useList<ProjectDetail>(api, `/brain/projects/${id}`, onLocked);
  const [gp, setGp] = useState({ page: 1, pageSize: 25, q: "" });
  const [mp, setMp] = useState({ page: 1, pageSize: 25, q: "" });
  const groups = useList<Paged<ProjectGroupRow>>(api, `/brain/projects/${id}/groups${query(gp)}`, onLocked);
  const maint = useList<Paged<ProjectMaintainerRow> & { viewerId: number | null }>(api, `/brain/projects/${id}/maintainers${query(mp)}`, onLocked);
  const [open, setOpen] = useState<Open | null>(null);
  const [err, setErr] = useState("");
  const [newName, setNewName] = useState("");
  const opener = useRef<Element | null>(null);
  const p = project.data;

  const reload = () => {
    project.reload();
    groups.reload();
    maint.reload();
    props.onChanged();
  };
  const show = (o: Open) => {
    opener.current = document.activeElement;
    setErr("");
    setOpen(o);
  };
  const close = () => {
    setOpen(null);
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
  };
  /** Runs one change; a refusal says why in the server's words and leaves the page as it was. */
  const run = async (method: "PUT" | "DELETE", path: string, body?: unknown): Promise<boolean> => {
    try {
      await api(method, `/brain/projects/${id}${path}`, body);
      setErr("");
      return true;
    } catch (e) {
      if (!lockOn401(e, onLocked)) setErr(failWords(e, "make that change"));
      return false;
    }
  };
  const confirm = async (a: Ask) => {
    let ok: boolean;
    if (a.kind === "name") ok = await run("DELETE", `/names/${encodeURIComponent(a.name)}`);
    else if (a.kind === "group") ok = await run("DELETE", `/groups/${a.group.id}`);
    else if (a.kind === "maintainer") ok = await run("DELETE", `/maintainers/${a.who.id}`);
    else {
      ok = await run("DELETE", "");
      if (ok) {
        props.onChanged();
        return props.onBack();
      }
    }
    if (ok) {
      setOpen(null);
      opener.current = null;
      reload();
    }
  };
  const addName = async (e: FormEvent) => {
    e.preventDefault();
    const n = newName.trim();
    if (!n) return setErr("Enter a repository name.");
    if (await run("PUT", "/names", { name: n })) {
      setNewName("");
      reload();
    }
  };
  const assign = async (groupId: number) => {
    if (await run("PUT", `/groups/${groupId}`)) reload();
  };
  const appoint = async (personId: number) => {
    if (await run("PUT", `/maintainers/${personId}`)) reload();
  };

  if (project.error && !p) {
    return (
      <>
        <div className="err" role="alert">
          Could not load the project ({project.error}).
        </div>
        <button type="button" className="btn" onClick={props.onBack}>
          All projects
        </button>
      </>
    );
  }
  if (!p) return <div className="empty">Loading…</div>;
  const only = p.repoNames.length === 1;
  const mrows = maint.data?.rows ?? [];
  const grows = groups.data?.rows ?? [];
  return (
    <>
      <div className="row2">
        <button type="button" className="btn sm" data-testid="project-back" onClick={props.onBack}>
          All projects
        </button>
      </div>
      <PageHeader
        title={p.name}
        lead={p.viewerMember ? "You are a member, so you are one of its maintainers." : "You are not a member of this project."}
        actions={
          <div className="row2">
            {/* Reading a project's memories or log is a told read for an Admin who is not a member (#1403): the page asks first. */}
            <button type="button" className="btn pri" aria-haspopup={p.viewerMember ? undefined : "dialog"} data-testid="project-open-memories" onClick={() => props.onRead("memories", p.name)}>
              Open memories
            </button>
            <button type="button" className="btn" aria-haspopup={p.viewerMember ? undefined : "dialog"} data-testid="project-open-log" onClick={() => props.onRead("log", p.name)}>
              Project log
            </button>
            {/* A project's requests hold text its members proposed: an Admin who is not a member confirms first on the Requests page, and its maintainers are told (#1404). */}
            <a className="btn" href={`#/me/memories/project/${props.id}/requests`} data-testid="project-open-requests">
              Requests
            </a>
            <button type="button" className="btn" aria-haspopup="dialog" data-testid="project-rename" onClick={() => show({ kind: "rename" })}>
              Rename…
            </button>
          </div>
        }
      />
      {err && (
        <div className="err" role="alert" data-testid="project-error">
          {err}
        </div>
      )}

      {/* The mockup's summary row (#1681): what the project keeps, the requests waiting, the flagged ones, Recently deleted and its members. */}
      <div className="sum left" data-testid="project-counts">
        {(
          [
            [p.kept, "Memories"],
            [p.requests, "Requests waiting"],
            [p.flagged, "Flagged"],
            [p.trashed, "Recently deleted"],
            [p.memberCount, "Members"],
          ] as const
        ).map(([n, label]) => (
          <div key={label}>
            <span className="big mono">{n}</span>
            <span className="cap">{label}</span>
          </div>
        ))}
      </div>

      <Section id="project-names-h" title="Repository names" help="Sessions in a repository with one of these names belong to this project. A fork has the same name, so it is the same project. A name belongs to one project.">
        <Panel>
          <ul className="mm-rows" aria-label="Repository names" data-testid="project-names">
            {p.repoNames.map((r) => (
              <li key={r.name}>
                <div>
                  <span className="mono" title={r.name}>
                    {r.name}
                  </span>
                </div>
                <span className="row2">
                  <button type="button" className="btn sm" disabled={only} aria-describedby={only ? "project-only-why" : undefined} aria-haspopup="dialog" aria-label={`Move ${r.name} to another project`} onClick={() => show({ kind: "move", name: r.name })}>
                    Move…
                  </button>
                  <button type="button" className="btn sm" disabled={only} aria-describedby={only ? "project-only-why" : undefined} aria-haspopup="dialog" aria-label={`Remove the name ${r.name}`} onClick={() => show({ kind: "name", name: r.name })}>
                    Remove
                  </button>
                </span>
              </li>
            ))}
          </ul>
          {only && (
            <div className="pm-note">
              <p className="hint" id="project-only-why">
                A project keeps at least one name, so this one cannot be moved or removed.
              </p>
            </div>
          )}
          <form className="ruleform" onSubmit={(e) => void addName(e)} autoComplete="off">
            <label className="vh" htmlFor="project-new-name">
              Another repository name
            </label>
            <input id="project-new-name" className="field" maxLength={100} placeholder="Another repository name" aria-describedby="project-new-name-h" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <button type="submit" className="btn" data-testid="project-add-name">
              Add name
            </button>
            <span className="hint" id="project-new-name-h">
              {REPO_RULE}
            </span>
          </form>
        </Panel>
      </Section>

      <Section id="project-groups-h" title="Groups" help="A person is a member when one of their groups is assigned. Members read the project's memories and send requests. Every change here is recorded in the project's change record and the Admin log.">
        <Panel className="mm-pop">
          <div className="tool">
            <SearchPick<GroupPick>
              api={api}
              id="project-group"
              label="Assign a group"
              one="group"
              many="groups"
              path={`/brain/projects/${id}/groups/pick`}
              option={(g) => ({ key: g.id, name: g.name, sub: groupPickLine(g), off: g.has ? "Already assigned" : "" })}
              onPick={(g) => void assign(g.id)}
              onError={(e) => lockOn401(e, onLocked)}
            />
          </div>
          {groups.data && groups.data.total === 0 && !gp.q ? (
            <div className="none" data-testid="project-no-groups">
              <b>No group assigned</b>
              <p className="hint">Nobody is a member, so no agent gets this project's memories. People keep their own memories of the repository.</p>
            </div>
          ) : (
            groups.data && (
              <>
                <ListFilter id="project-groups-filter" what="assigned groups" total={groups.data.total} value={gp.q} onChange={(q) => setGp({ ...gp, page: 1, q })} />
                {grows.length === 0 ? (
                  <div className="none">
                    <b>No group matches</b>
                    <p className="hint">Clear the filter to see them all.</p>
                  </div>
                ) : (
                  <ul className="mm-rows" aria-label="Assigned groups" data-testid="project-groups">
                    {grows.map((g) => (
                      <li key={g.id}>
                        <div>
                          <b title={g.name}>{g.name}</b>
                          <span className="sub">
                            {peopleWord(g.people)}
                            {g.peopleNames.length ? `: ${fewNames(g.peopleNames)}` : ""}
                          </span>
                        </div>
                        <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Remove the ${g.name} group`} onClick={() => show({ kind: "group", group: g })}>
                          Remove…
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          )}
          {groups.data && groups.data.total > 0 && <Pager id="project-groups" page={groups.data.page} pageSize={groups.data.pageSize} total={groups.data.total} onPage={(n) => setGp({ ...gp, page: n })} onSize={(n) => setGp({ ...gp, page: 1, pageSize: n })} />}
        </Panel>
      </Section>

      <Section id="project-maint-h" title="Maintainers" help="Maintainers add, change, link and remove the project's memories, and decide requests. An Admin who is a member is always one. Appointing or removing one is recorded in the project's change record and the Admin log.">
        <Panel className="mm-pop">
          <div className="tool">
            <SearchPick<{ id: number; name: string }>
              api={api}
              id="project-maintainer"
              label="Appoint a maintainer"
              one="member"
              many="members"
              path={`/brain/projects/${id}/maintainers/pick`}
              why={p.memberCount ? undefined : "Assign a group first. A maintainer is a member."}
              option={(m) => ({ key: m.id, name: m.name, sub: "A member", off: "" })}
              onPick={(m) => void appoint(m.id)}
              onError={(e) => lockOn401(e, onLocked)}
            />
          </div>
          {maint.data && maint.data.total === 0 && !mp.q ? (
            <div className="warnbar" role="status" data-testid="project-no-maintainer">
              <span className="tx">
                <b>No maintainer.</b> A request would wait until you appoint one.
              </span>
            </div>
          ) : (
            maint.data && (
              <>
                <ListFilter id="project-maint-filter" what="maintainers" total={maint.data.total} value={mp.q} onChange={(q) => setMp({ ...mp, page: 1, q })} />
                {mrows.length === 0 ? (
                  <div className="none">
                    <b>No maintainer matches</b>
                    <p className="hint">Clear the filter to see them all.</p>
                  </div>
                ) : (
                  <ul className="mm-rows" aria-label="Maintainers" data-testid="project-maintainers">
                    {mrows.map((m) => (
                      <li key={m.id}>
                        <div>
                          <NameCell name={m.name} admin={m.admin} />
                          {m.id === maint.data?.viewerId && <span className="chip">You</span>}
                          <span className="sub">
                            {m.admin ? "An Admin and a member, so a maintainer" : `Appointed${m.appointedBy ? ` by ${m.appointedBy}` : ""}`}
                            {m.inGroups.length ? `. In ${fewNames(m.inGroups)}` : ""}
                          </span>
                        </div>
                        {!m.admin && (
                          <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Remove ${m.name} as a maintainer`} onClick={() => show({ kind: "maintainer", who: m })}>
                            Remove…
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          )}
          {maint.data && maint.data.total > 0 && <Pager id="project-maint" page={maint.data.page} pageSize={maint.data.pageSize} total={maint.data.total} onPage={(n) => setMp({ ...mp, page: n })} onSize={(n) => setMp({ ...mp, page: 1, pageSize: n })} />}
        </Panel>
      </Section>

      <Section id="project-del-h" title="Delete project">
        <Panel>
          <div className="srow">
            <div className="setname">
              <b>Delete {p.name}</b>
              <p className="hint ink2" id="project-del-why">
                {p.memories ? holdsWords(p.memories) : EMPTY_DELETE_WORDS}
              </p>
            </div>
            <button type="button" className="btn bad" disabled={p.memories > 0} aria-describedby="project-del-why" aria-haspopup="dialog" data-testid="project-delete" onClick={() => show({ kind: "delete" })}>
              Delete project…
            </button>
          </div>
        </Panel>
      </Section>

      {open?.kind === "rename" && <RenameDialog api={api} id={id} name={p.name} onClose={close} onLocked={onLocked} onDone={() => { setOpen(null); opener.current = null; reload(); }} />}
      {open?.kind === "move" && <MoveNameDialog api={api} from={{ id, name: p.name }} repo={open.name} onClose={close} onLocked={onLocked} onDone={() => { setOpen(null); opener.current = null; reload(); }} />}
      {open?.kind === "name" && <ConfirmDialog id="removeNameTitle" title={<>Remove the name {open.name}?</>} words={`Sessions that start in a repository called ${open.name} will no longer belong to ${p.name}; one is made for them the next time one starts. Sessions already running keep the project they started in.`} yes="Remove name" err={err} onYes={() => void confirm(open)} onClose={close} />}
      {open?.kind === "group" && <ConfirmDialog id="unassignGroupTitle" title={<>Remove the {open.group.name} group?</>} words={`${peopleWord(open.group.people)} in it stop being members of ${p.name} unless another assigned group has them. This is recorded in the project's change record and the Admin log.`} yes="Remove group" danger err={err} onYes={() => void confirm(open)} onClose={close} />}
      {open?.kind === "maintainer" && <ConfirmDialog id="unappointTitle" title={<>Remove {open.who.name} as a maintainer?</>} words={`They stay a member of ${p.name} but can no longer add, change or remove its memories or decide requests. This is recorded in the project's change record and the Admin log.`} yes="Remove maintainer" danger err={err} onYes={() => void confirm(open)} onClose={close} />}
      {open?.kind === "delete" && <ConfirmDialog id="deleteProjectTitle" title={<>Delete {p.name}?</>} words={`${EMPTY_DELETE_WORDS} A session in one of its repositories later makes a new project with no members.`} yes="Delete project" danger err={err} onYes={() => void confirm(open)} onClose={close} />}
    </>
  );
}
