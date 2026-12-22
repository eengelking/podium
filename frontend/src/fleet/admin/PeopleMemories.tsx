// Admin > Memories > People's memories (#1403, SPEC 13.3 and 13.8, mockup/podium-admin-memories.html "people, with counts only" and "one person's memories"). The list of people holds counts and no content. Opening a
// person's list, or one of their memories, is a told read: the confirmation first, the person told in the console and in `podium-reporter` while it is open, and a line left afterward. There is no search or filter over
// a person's memories, and the list sorts by a date or by state only; an Admin reads, deletes and purges and never edits. A person's memory searches, offers and votes are theirs alone, and no page here shows them.
import { useEffect, useRef, useState } from "react";
import { PageHeader, Panel } from "./Page";
import { AdminMemoryPage } from "./AdminMemoryPage";
import { query, type AdminApi, type Sorting } from "./adminApi";
import type { BrainPeople, BrainPerson, ListedMemory, PersonMemories } from "./brainAdmin";
import { MemoryTable, type SortChoice } from "./MemoryTable";
import { Pager } from "./Pager";
import { RemoveMemory } from "./RemoveMemory";
import { SortTh } from "./SortTh";
import { ConfirmReadDialog, ReadBanner, ReadWaiting, sayDone, sayPurged, useTold } from "./ToldRead";
import { useList } from "./useList";

export const PEOPLE_MEMORIES_LEAD = "How many memories each person holds. Opening a person's list or a memory reads their content, and they are told every time.";

const SORTS: SortChoice[] = [
  { value: "changed:desc", text: "Changed, newest first" },
  { value: "changed:asc", text: "Changed, oldest first" },
  { value: "created:desc", text: "Created, newest first" },
  { value: "created:asc", text: "Created, oldest first" },
  { value: "state:desc", text: "State, Recently deleted first" },
  { value: "state:asc", text: "State, active first" },
];
const SORTABLE: ReadonlySet<string> = new Set(["state", "changed"]);

type View = { k: "people" } | { k: "person"; person: { id: number; name: string } } | { k: "memory"; person: { id: number; name: string }; id: string; name: string };

/** The page's own words for a read that ended on the Admin's say: the person's notice clears by itself, and the record line stays. */
const stopped = () => sayDone("memory-read-stopped", "You stopped reading", "The notice clears for them in about 30 seconds. The record line stays.");

export function PeopleMemoriesTab({ api, onLocked }: { api: AdminApi; onLocked: () => void }) {
  const [view, setView] = useState<View>({ k: "people" });
  // The people whose list this Admin has said yes to, so the next page or a return from one memory is not asked again.
  const [asked, setAsked] = useState<ReadonlySet<number>>(new Set());
  // Back at the list of people the Admin's yes is spent: opening a person again is a new read and is asked again.
  const toPeople = () => (setAsked(new Set()), setView({ k: "people" }));
  if (view.k === "memory")
    return (
      <AdminMemoryPage
        api={api}
        id={view.id}
        name={view.name}
        scope={{ kind: "person", person: view.person }}
        backLabel={`All of ${view.person.name}'s memories`}
        onBack={() => setView({ k: "person", person: view.person })}
        onStop={() => (stopped(), toPeople())}
        onLocked={onLocked}
      />
    );
  if (view.k === "person")
    return (
      <PersonMemoriesPage
        api={api}
        person={view.person}
        confirmed={asked.has(view.person.id)}
        onOpened={() => setAsked((s) => (s.has(view.person.id) ? s : new Set(s).add(view.person.id)))}
        onOpen={(id, name) => setView({ k: "memory", person: view.person, id, name })}
        onBack={toPeople}
        onStop={() => (stopped(), toPeople())}
        onLocked={onLocked}
      />
    );
  return <PeopleList api={api} onOpen={(p) => setView({ k: "person", person: p })} onLocked={onLocked} />;
}

function PeopleList({ api, onOpen, onLocked }: { api: AdminApi; onOpen: (p: { id: number; name: string }) => void; onLocked: () => void }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [by, setBy] = useState<Sorting>({ sort: "name", dir: "asc" });
  const [q, setQ] = useState("");
  const list = useList<BrainPeople>(api, `/brain/people${query({ page, pageSize, sort: by.sort, dir: by.dir, q: q.trim() })}`, onLocked);
  const d = list.data;
  const onSort = (next: Sorting) => (setBy(next), setPage(1));
  return (
    <>
      <PageHeader title="People's memories" lead={PEOPLE_MEMORIES_LEAD} />
      <Panel>
        <div className="tool">
          <div className="f grow mm-search">
            <label htmlFor="people-q">Find a person</label>
            <input id="people-q" className="field" type="search" autoComplete="off" placeholder="Part of a name" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
          </div>
        </div>
        {list.error && (
          <div className="err" role="alert">
            Could not load people ({list.error}).
          </div>
        )}
        {d && d.rows.length === 0 && (
          <div className="none" data-testid="people-memories-empty">
            <b>{q.trim() ? "No person matches" : "No people yet"}</b>
            <p className="hint">{q.trim() ? "Clear the search to see everyone." : "Create a person on the People page."}</p>
          </div>
        )}
        {d && d.rows.length > 0 && (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-fixed" aria-label="People and how many memories each holds" data-testid="people-memories">
                <thead>
                  <tr>
                    <SortTh label="Person" k="name" by={by} onSort={onSort} />
                    <SortTh label="Memories" k="memories" by={by} onSort={onSort} num />
                    <SortTh label="Recently deleted" k="trashed" by={by} onSort={onSort} num />
                    <th scope="col">
                      <span className="vh">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((p: BrainPerson) => (
                    <tr key={p.id}>
                      <td className="name">
                        <b>{p.name}</b> {p.revoked && <span className="chip">Revoked</span>}
                      </td>
                      <td className="mm-c mm-num" data-l="Memories">
                        <span className="mono">{p.memories}</span>
                      </td>
                      <td className="mm-c mm-num" data-l="Recently deleted">
                        <span className="mono">{p.trashed}</span>
                      </td>
                      <td className="n mm-c">
                        <div className="acts">
                          <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Read ${p.name}'s memories`} disabled={p.memories + p.trashed === 0} data-testid={`people-read-${p.name}`} onClick={() => onOpen({ id: p.id, name: p.name })}>
                            Read memories…
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {d && d.counted !== undefined && <p className="hint">Sorted by a count over the first {d.counted} people.</p>}
        {d && <Pager id="people-memories-pager" page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />}
        <div className="pm-note">
          <p className="hint">A person's memory searches, offers, conflicts, import lists, sync state, directory rules and votes are theirs alone. Admin has no page that shows them.</p>
        </div>
      </Panel>
    </>
  );
}

function PersonMemoriesPage(props: {
  api: AdminApi;
  person: { id: number; name: string };
  confirmed: boolean;
  onOpened: () => void;
  onOpen: (id: string, name: string) => void;
  onBack: () => void;
  onStop: () => void;
  onLocked: () => void;
}) {
  const { api, person, onLocked } = props;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [by, setBy] = useState<Sorting>({ sort: "changed", dir: "desc" });
  const [removing, setRemoving] = useState<{ m: ListedMemory; purge: boolean } | null>(null);
  const path = `/brain/people/${person.id}/memories${query({ page, pageSize, sort: by.sort, dir: by.dir })}`;
  const told = useTold<PersonMemories>(api, path, onLocked, { confirmed: props.confirmed, keepAlive: () => api("POST", `/brain/people/${person.id}/reading`, undefined, { background: true }) });
  const d = told.data;
  // A ref keeps the effect to one run per answer: a parent render makes a new `onOpened`, and a late run after Stop reading would add the person back.
  const opened = useRef(props.onOpened);
  opened.current = props.onOpened;
  useEffect(() => {
    if (d) opened.current();
  }, [d]);
  // A delete or a purge can leave the page it was on empty, and the pager is drawn with the rows: step back one.
  useEffect(() => {
    if (d && d.rows.length === 0 && d.total > 0 && d.page > 1) setPage(d.page - 1);
  }, [d]);
  const name = person.name;
  const back = (
    <div className="mm-backrow">
      <button type="button" className="back" onClick={props.onBack}>
        All people
      </button>
    </div>
  );
  if (!d)
    return (
      <>
        {back}
        {told.need && (
          <ConfirmReadDialog
            id="person-confirm"
            title={`Read ${name}'s memories?`}
            text={
              <>
                <b>{name} is told.</b> You can read, delete and purge. You cannot add, edit, search or filter. The Admin log records your name, {name}'s and the time, never the text.
              </>
            }
            confirm={told.need}
            yes={`Read and tell ${name}`}
            onYes={told.confirm}
            onClose={props.onBack}
          />
        )}
        <ReadWaiting told={told} onBack={props.onBack} what={`${name}'s memories`} />
      </>
    );
  const onSort = (next: Sorting) => (setBy(next), setPage(1));
  return (
    <>
      {back}
      <PageHeader title={`${name}'s memories`} lead="You can read, delete and purge. There is no search or filter, and no edit." />
      {/* The Admin's own list tells no one (the server names no one to tell), so no red line says it does. */}
      {d.told.names.length > 0 && <ReadBanner words={`Reading ${name}'s memories as an Admin. You cannot add or edit.`} who={`${name} is told while you read, in the console and in their session, and a line stays afterward.`} onStop={props.onStop} />}
      <Panel>
        {d.rows.length === 0 && !(d.total > 0 && d.page > 1) ? (
          <div className="none">
            <b>No memories</b>
            <p className="hint">{name} has none.</p>
          </div>
        ) : (
          <>
            <MemoryTable
              caption={`Memories of ${name}`}
              rows={d.rows}
              kind="person"
              by={by}
              sorts={SORTS}
              sortable={SORTABLE}
              onSort={onSort}
              onAct={(m, act) => (act === "open" ? props.onOpen(m.id, m.name) : setRemoving({ m, purge: act === "purge" }))}
            />
            <Pager id="person-memories-pager" page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
          </>
        )}
      </Panel>
      {removing && (
        <RemoveMemory
          api={api}
          id={removing.m.id}
          name={removing.m.name}
          purge={removing.purge}
          owner={{ kind: "person", name }}
          member={false}
          told={d.told}
          onClose={() => setRemoving(null)}
          onDone={(r) => {
            const people = r.told === 0 ? "" : ` ${name} is told.`;
            if (removing.purge) sayPurged(people);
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
