// A project's memories and its log in Admin > Memories (#1403, SPEC 13.3 and 13.8, mockup/podium-admin-memories.html "a project's memories" and "the memory log"). An Admin who is a member of the project reads as one of its
// maintainers: the read is logged, nobody gets a notice, and the list shows the weight and the last use. An Admin who is not a member makes a told read: the confirmation first, the maintainers told in the console and in
// `podium-reporter` while it is open (its members and the other Admins when there is no maintainer), and a line left in the project's record. Nothing here edits a memory. The Admin can search the project's memories
// (#1587): the words are told to the maintainers, in the notice and in the project's log, and kept in the Admin log, which the confirmation says first.
import { useEffect, useState } from "react";
import { IconBack } from "../components/Icons";
import { whenOf } from "../recordLines";
import { AdminMemoryPage } from "./AdminMemoryPage";
import { query, type AdminApi, type Sorting } from "./adminApi";
import { ACT_WORDS, toldNames, type BrainLog, type ReadConfirm, type ListedMemory, type ProjectMemories as ProjectList } from "./brainAdmin";
import { MemoryTable, type SortChoice } from "./MemoryTable";
import { Pager } from "./Pager";
import { PageHeader, Panel } from "./Page";
import { RemoveMemory } from "./RemoveMemory";
import { ConfirmReadDialog, ReadBanner, ReadWaiting, sayDone, toldSentence, useTold } from "./ToldRead";

const TYPES = ["", "user", "feedback", "project", "reference"] as const;
const BASE_SORTS: SortChoice[] = [
  { value: "changed:desc", text: "Changed, newest first" },
  { value: "created:desc", text: "Created, newest first" },
];
const MEMBER_SORTS: SortChoice[] = [...BASE_SORTS, { value: "used:desc", text: "Last used, newest first" }, { value: "weight:desc", text: "Weight, heaviest first" }];
/** A search is ranked by the brain's index, so its table has the one order. */
const RANKED: SortChoice[] = [{ value: "relevance:desc", text: "Best match first" }];
const NONE: ReadonlySet<string> = new Set();

type View = { k: "list" } | { k: "log" } | { k: "memory"; id: string; name: string };

export function ProjectMemoriesPage(props: { api: AdminApi; project: { id: number; name: string }; start: "memories" | "log"; onBack: () => void; onLocked: () => void }) {
  const { api, project, onLocked } = props;
  const [view, setView] = useState<View>({ k: props.start === "log" ? "log" : "list" });
  const [asked, setAsked] = useState(false);
  const stop = () => {
    sayDone("memory-read-stopped", "You stopped reading", "The notice clears for them in about 30 seconds. The record line stays.");
    props.onBack();
  };
  if (view.k === "memory")
    return (
      <AdminMemoryPage api={api} id={view.id} name={view.name} scope={{ kind: "project", project }} backLabel={`All memories of ${project.name}`} onBack={() => setView({ k: "list" })} onStop={stop} onLocked={onLocked} />
    );
  if (view.k === "log") return <ProjectLogPage api={api} project={project} onBack={props.onBack} onStop={stop} onLocked={onLocked} />;
  return <MemoriesList api={api} project={project} confirmed={asked} onOpened={() => setAsked(true)} onOpen={(id, name) => setView({ k: "memory", id, name })} onLog={() => setView({ k: "log" })} onBack={props.onBack} onStop={stop} onLocked={onLocked} />;
}

const backTo = (label: string, onBack: () => void) => (
  <div className="mm-backrow">
    <button type="button" className="back" data-testid="project-memories-back" onClick={onBack}>
      <IconBack />
      {label}
    </button>
  </div>
);

/** The words of the red line: who is told while the Admin, who is not a member, reads. */
function toldLine(told: { names: string[]; more: number }, what: string): string {
  if (told.names.length === 0) return "The Admin log records it.";
  return `${toldNames(told)} ${told.names.length + told.more > 1 ? "are" : "is"} told while you read, in the console and in their session, and a line stays in the project's ${what}.`;
}

function MemoriesList(props: { api: AdminApi; project: { id: number; name: string }; confirmed: boolean; onOpened: () => void; onOpen: (id: string, name: string) => void; onLog: () => void; onBack: () => void; onStop: () => void; onLocked: () => void }) {
  const { api, project, onLocked } = props;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [by, setBy] = useState<Sorting>({ sort: "changed", dir: "desc" });
  const [type, setType] = useState("");
  // What was typed, and what was searched: a search is made only when the Admin asks for one (Enter or Search), because the maintainers are told every one.
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [removing, setRemoving] = useState<{ m: ListedMemory; purge: boolean } | null>(null);
  const searching = words !== "";
  const path = `/brain/projects/${project.id}/memories${searching ? query({ q: words, type }) : query({ page, pageSize, sort: by.sort, type })}`;
  const told = useTold<ProjectList>(api, path, onLocked, { confirmed: props.confirmed, quiet: (d) => d.member, keepAlive: () => api("POST", `/brain/projects/${project.id}/reading`, { what: "memories" }, { background: true }) });
  const d = told.data;
  const { onOpened } = props;
  useEffect(() => {
    if (d) onOpened();
  }, [d, onOpened]);
  const back = backTo(`${project.name} settings`, props.onBack);
  if (!d)
    return (
      <>
        {back}
        {told.need && (
          <ConfirmReadDialog
            id="project-confirm"
            title={`Read ${project.name}'s memories?`}
            text={
              <>
                You are not a member of {project.name}. <b>{toldSentence(told.need, "that you read its memories, and the words you search them for")}</b> The Admin log records your name, the project, the time and the words you search for, never a memory's text.
              </>
            }
            confirm={told.need}
            yes="Read and tell them"
            onYes={told.confirm}
            onClose={props.onBack}
          />
        )}
        <ReadWaiting told={told} onBack={props.onBack} what={`${project.name}'s memories`} />
      </>
    );
  const logButton = (
    <button type="button" className="btn" data-testid="project-memories-log" onClick={props.onLog}>
      Project log
    </button>
  );
  return (
    <>
      {back}
      <PageHeader
        title={`${project.name}: memories`}
        lead={d.member ? "You maintain these. What you do is recorded in the memory log, and nobody gets a read notice. Add or change a memory in My memories." : "You can read, delete and purge. Only a maintainer can add or edit."}
        actions={<div className="row2">{logButton}</div>}
      />
      {!d.member && <ReadBanner words={`Reading ${project.name}'s memories as an Admin who is not a member. You cannot add or edit.`} who={toldLine(d.told, "record")} onStop={props.onStop} />}
      <Panel>
        <form
          className="tool"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setWords(typed.replace(/\s+/g, " ").trim());
            setPage(1);
          }}
        >
          <div className="f grow mm-search">
            <label htmlFor="project-memories-search">Search</label>
            <input id="project-memories-search" className="field" type="search" autoComplete="off" placeholder="Words, or #tag for one tag" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <div className="f">
            <label htmlFor="project-memories-type">Type</label>
            <select id="project-memories-type" className="field" value={type} onChange={(e) => (setType(e.target.value), setPage(1))}>
              {TYPES.map((t) => (
                <option key={t} value={t}>
                  {t === "" ? "All" : t}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="btn" data-testid="project-memories-search-go">
            Search
          </button>
        </form>
        <p className="hint" role="status" data-testid="project-memories-search-hint">
          {d.member
            ? "A search is in the project's memory log and the Admin log. Nobody is told."
            : d.told.names.length === 0
              ? "Nobody else is on this project to tell. It stays in the project's log and the Admin log."
              : `${toldNames(d.told)} ${d.told.names.length + d.told.more > 1 ? "see" : "sees"} what you search for, in the console and in their session. It stays in the project's log and the Admin log.`}
        </p>
        {told.error && (
          <div className="err" role="alert" data-testid="project-memories-search-error">
            {told.error}
          </div>
        )}
        {d.rows.length === 0 ? (
          <div className="none" data-testid="project-memories-empty">
            <b>{searching || type ? "No memory matches" : "No memories yet"}</b>
            <p className="hint">{searching ? "Clear the search, or set the type back to All. A search finds a word in a memory's name, description or tags." : type ? "Set the type back to All." : "Memories appear here when a maintainer adds one or approves a request."}</p>
          </div>
        ) : (
          <MemoryTable
            caption={`Memories of ${project.name}`}
            rows={d.rows}
            kind="project"
            member={d.member}
            by={searching ? { sort: "relevance", dir: "desc" } : by}
            sorts={searching ? RANKED : d.member ? MEMBER_SORTS : BASE_SORTS}
            sortable={NONE}
            onSort={(next) => (setBy({ sort: next.sort, dir: "desc" }), setPage(1))}
            onAct={(m, act) => (act === "open" ? props.onOpen(m.id, m.name) : setRemoving({ m, purge: act === "purge" }))}
          />
        )}
        {searching && d.search?.more && (
          <p className="hint" data-testid="project-memories-search-more">
            Showing the best matches. Search for more words to narrow them.
          </p>
        )}
        {d.total > 0 && !searching && <Pager id="project-memories-pager" page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
      </Panel>
      {removing && (
        <RemoveMemory
          api={api}
          id={removing.m.id}
          name={removing.m.name}
          purge={removing.purge}
          owner={{ kind: "project", name: project.name }}
          member={d.member}
          told={d.told}
          onClose={() => setRemoving(null)}
          onDone={(r) => {
            const people = r.told === 0 ? "" : ` ${r.told === 1 ? "1 person is" : `${r.told} people are`} told.`;
            if (removing.purge) sayDone("memory-removed", "Purged. Now rotate the secret", `Every copy Podium holds is gone.${people}`);
            else sayDone("memory-removed", "Deleted", `${removing.m.name} is in Recently deleted.${people}`);
            setRemoving(null);
            told.reload();
          }}
          onLocked={onLocked}
        />
      )}
    </>
  );
}

/** The log of a whole project: every touch of its memories, with who, which agent and when, never any text. Reading it is the same told read as reading its memories. */
function ProjectLogPage(props: { api: AdminApi; project: { id: number; name: string }; onBack: () => void; onStop: () => void; onLocked: () => void }) {
  const { api, project } = props;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  // A member's read asks nothing and tells no one, so only a read that was confirmed is pinged and shows the red line.
  const [by, setBy] = useState<ReadConfirm | null>(null);
  const told = useTold<BrainLog>(api, `/brain/projects/${project.id}/log${query({ page, pageSize })}`, props.onLocked, {
    keepAlive: () => (by ? api("POST", `/brain/projects/${project.id}/reading`, { what: "log" }, { background: true }) : Promise.resolve()),
  });
  const d = told.data;
  const asked = told.need;
  useEffect(() => {
    if (asked) setBy(asked);
  }, [asked]);
  const back = backTo(`${project.name} settings`, props.onBack);
  if (!d)
    return (
      <>
        {back}
        {told.need && (
          <ConfirmReadDialog
            id="project-log-confirm"
            title={`Read ${project.name}'s log?`}
            text={
              <>
                You are not a member of {project.name}. <b>{toldSentence(told.need, "that you read its memory log")}</b> The Admin log records your name, the project and the time, never the text.
              </>
            }
            confirm={told.need}
            yes="Read the log and tell them"
            onYes={told.confirm}
            onClose={props.onBack}
          />
        )}
        <ReadWaiting told={told} onBack={props.onBack} what={`${project.name}'s log`} />
      </>
    );
  return (
    <>
      {back}
      <PageHeader title={`${project.name}: log`} lead="Every touch of a memory, with who, which agent and when. Never the text. Nothing here can be removed." />
      {by && <ReadBanner words={`Reading ${project.name}'s memory log as an Admin who is not a member. You cannot add or edit.`} who={toldLine(by.who, "record")} onStop={props.onStop} />}
      <Panel>
        {d.total === 0 ? (
          <div className="none">
            <b>Nothing logged yet</b>
            <p className="hint">An entry appears when a memory is made or touched.</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-namefirst" aria-label={`Log of ${project.name}`} data-testid="project-log">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Agent</th>
                    <th scope="col">Act</th>
                    <th scope="col">Memory</th>
                  </tr>
                </thead>
                <tbody>
                  {d.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="mm-c" data-l="When">
                        <span className="mono muted">{whenOf(e.t)}</span>
                      </td>
                      <td className="mm-c" data-l="Agent">
                        {e.agentName ?? (e.personId === null ? "Podium" : "In the console")}
                      </td>
                      <td className="mm-c" data-l="Act">
                        {ACT_WORDS[e.act] ?? e.act}
                      </td>
                      <td className="name" data-l="Memory">
                        {e.memoryId ? <span className="mono mm-id">{e.memoryId}</span> : e.loadedCount !== null ? `${e.query === undefined ? "" : `“${e.query}”: `}${e.loadedCount} memories` : ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {d.total > 0 && <Pager id="project-log-pager" page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
      </Panel>
    </>
  );
}
