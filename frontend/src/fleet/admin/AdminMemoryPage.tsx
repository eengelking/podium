// One memory in Admin > Memories (#1403, SPEC 13.3 and 13.8, mockup/podium-admin-memories.html "one memory"): its text, resources, history, details and, for a project's, its log. Opening a person's memory, or a project's the
// Admin is not a member of, is a told read: the confirmation comes first, a red line says who is told while it is open, and the page pings the server so they keep seeing it. An Admin reads, deletes and purges here and
// never edits: there is no edit, pin, vote or restore (a person changes their own in My memories, and a maintainer a project's). The text of a memory is data: it is drawn as Markdown (#1850), every piece a text node or an element,
// so it never becomes markup of its own. A link to another memory is that memory's name as plain words, and whose it is, when not these people's, is told too.
import { useRef, useState, type ReactNode } from "react";
import "../myMemories.css";
import { IconBack, IconX } from "../components/Icons";
import { dayOf, FlagReasons, StateBadge } from "../memoriesView";
import { whenOf } from "../recordLines";
import { query, type AdminApi } from "./adminApi";
import { ACT_WORDS, PURGE_CODE_WORDS, toldNames, type BrainLog, type BrainMemoryRead, type ReadConfirm } from "./brainAdmin";
import { Pager } from "./Pager";
import { Panel, Section } from "./Page";
import { RemoveMemory, type Removed } from "./RemoveMemory";
import { AlsoSentences, ConfirmReadDialog, ReadBanner, ReadWaiting, sayDone, sayPurged, toldSentence, useTold } from "./ToldRead";
import { Md, targetsOf } from "../MemoryText";

/** Whose memory it is as the page that opened it knows: the person whose list it came from, or the project. */
export type MemoryScope = { kind: "person"; person: { id: number; name: string } } | { kind: "project"; project: { id: number; name: string } };

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="kvrow">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** The yes button: the one person by name, or "them" (#1850). */
function yesWords(c: ReadConfirm, person: string | null): string {
  const groups = [...(c.quiet ? [] : [{ scope: person === null ? "project" : "person", name: person }]), ...(c.also ?? []).map((a) => ({ scope: a.scope, name: a.whose }))];
  const only = groups.length === 1 ? groups[0]! : null;
  return only?.scope === "person" ? `Open and tell ${only.name}` : "Open and tell them";
}

/** A project memory's log: who touched it and how, never the text. Reading it is a told read of its own for an Admin who is not a member. */
function MemoryLog({ api, id, project, member, onLocked }: { api: AdminApi; id: string; project: { id: number; name: string }; member: boolean; onLocked: () => void }) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const [open, setOpen] = useState(member);
  const path = `/brain/memories/${id}/log${query({ page, pageSize: size })}`;
  const keep = () => api("POST", `/brain/projects/${project.id}/reading`, { what: "memory-log" }, { background: true });
  // A member's log asks nothing, so it is read when the page is: nobody is told, and nothing is pinged. Another Admin's waits for the click and the confirmation.
  const told = useTold<BrainLog>(api, open ? path : null, onLocked, { keepAlive: keep, quiet: () => member });
  if (!open)
    return (
      <div className="mm-pad">
        <button type="button" className="btn sm" aria-haspopup="dialog" data-testid="memory-log-open" onClick={() => setOpen(true)}>
          Open the log…
        </button>
      </div>
    );
  const log = told.data;
  return (
    <>
      {told.need && (
        <ConfirmReadDialog
          id="memory-log-confirm"
          title="Read this memory's log?"
          text={toldSentence(told.need, "that you read the log")}
          confirm={told.need}
          yes="Read the log and tell them"
          onYes={told.confirm}
          onClose={() => setOpen(false)}
        />
      )}
      {told.error && (
        <div className="err" role="alert">
          {told.error}
        </div>
      )}
      {log &&
        (log.total === 0 ? (
          <div className="none">
            <b>Nothing logged yet</b>
            <p className="hint">An entry appears when this memory is touched.</p>
          </div>
        ) : (
          <>
            <div className="tw2">
              <table className="ptab mm-list mm-namefirst" aria-label="Log of this memory" data-testid="memory-log">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">Act</th>
                  </tr>
                </thead>
                <tbody>
                  {log.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="mm-c" data-l="When">
                        <span className="mono muted">{whenOf(e.t)}</span>
                      </td>
                      <td className="mm-c" data-l="Who">
                        {e.agentName ? `${e.agentName}, an agent` : e.personId === null ? "Podium" : "A person"}
                      </td>
                      <td className="name" data-l="Act">
                        {ACT_WORDS[e.act] ?? e.act}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager id="memory-log-pager" page={log.page} pageSize={log.pageSize} total={log.total} onPage={setPage} onSize={(s) => (setSize(s), setPage(1))} />
          </>
        ))}
    </>
  );
}

export function AdminMemoryPage(props: { api: AdminApi; id: string; name: string; scope: MemoryScope; backLabel: string; onBack: () => void; onStop: () => void; onLocked: () => void }) {
  const { api, id, scope, onLocked } = props;
  const owner = scope.kind === "person" ? scope.person : scope.project;
  const keep = () => (scope.kind === "person" ? api("POST", `/brain/people/${scope.person.id}/reading`, undefined, { background: true }) : api("POST", `/brain/projects/${scope.project.id}/reading`, { what: "memories" }, { background: true }));
  // A member's own read tells no one, so only the people a linked name belongs to (#1850) are kept seeing it.
  const memberRead = (d: BrainMemoryRead) => d.memory.kind === "project" && d.memory.weight !== undefined;
  const keepAll = async () => {
    const d = told.data;
    if (!d) return;
    if (!memberRead(d)) await keep();
    // Each is sent though another fails, so one person who is gone does not stop the rest being kept told.
    await Promise.allSettled((d.alsoTold ?? []).map((a) =>
      api("POST", a.scope === "person" ? `/brain/people/${a.id}/reading` : `/brain/projects/${a.id}/reading`, { what: a.scope === "person" ? "name" : "memory-name" }, { background: true })));
  };
  const told = useTold<BrainMemoryRead>(api, `/brain/memories/${id}`, onLocked, { keepAlive: keepAll, quiet: (d) => memberRead(d) && !d.alsoTold });
  const targets = targetsOf(Object.entries(told.data?.linkNames ?? {}).map(([linked, name]) => ({ id: linked, name })));
  const [removing, setRemoving] = useState<"delete" | "purge" | null>(null);
  const opener = useRef<Element | null>(null);

  const data = told.data;
  const m = data?.memory;
  const back = (
    <div className="mm-backrow">
      <button type="button" className="back" data-testid="memory-back" onClick={props.onBack}>
        <IconBack />
        {props.backLabel}
      </button>
    </div>
  );
  if (!m)
    return (
      <>
        {back}
        {told.need && (
          <ConfirmReadDialog
            id="memory-confirm"
            title={`Open ${props.name}?`}
            text={
              told.need.quiet ? (
                <>
                  {scope.kind === "person" ? "This is your own memory." : `You read ${owner.name}'s memory as a maintainer.`}
                  <AlsoSentences also={told.need.also ?? []} /> The Admin log records it, never the text.
                </>
              ) : scope.kind === "person" ? (
                <>
                  This is {owner.name}'s memory. <b>{owner.name} is told</b> that you opened it{told.need.flagReason ? ", including why it was flagged" : ""}.
                  <AlsoSentences also={told.need.also ?? []} /> The Admin log records it, never the text.
                </>
              ) : (
                <>
                  <b>{toldSentence(told.need, told.need.flagReason ? "that you opened this memory, including why it was flagged" : "that you opened this memory")}</b>
                  <AlsoSentences also={told.need.also ?? []} /> The Admin log records it, never the text.
                </>
              )
            }
            confirm={told.need}
            yes={yesWords(told.need, scope.kind === "person" ? owner.name : null)}
            onYes={told.confirm}
            onClose={props.onBack}
          />
        )}
        <ReadWaiting told={told} onBack={props.onBack} what="this memory" />
      </>
    );

  const person = m.kind === "personal";
  // A flagged memory is read with the reasons its flaggers gave, and the page says so (#1586).
  const why = data.flaggedBy !== undefined && data.flaggedBy.length > 0 ? data.flaggedBy : null;
  const member = !person && m.weight !== undefined;
  const reload = () => told.reload();
  const close = () => {
    setRemoving(null);
    const el = opener.current;
    opener.current = null;
    if (el instanceof HTMLElement && el.isConnected) el.focus();
  };
  const ask = (what: "delete" | "purge") => (e: { currentTarget: Element }) => {
    opener.current = e.currentTarget;
    setRemoving(what);
  };
  const done = (purged: boolean) => (r: Removed) => {
    const people = r.told === 0 ? "" : ` ${r.told === 1 ? "1 person is" : `${r.told} people are`} told.`;
    if (purged) sayPurged(people);
    else sayDone("memory-removed", "Deleted", `${m.name ?? "The memory"} is in Recently deleted${r.endsAt ? ` until ${dayOf(r.endsAt)}` : ""}.${people}`);
    setRemoving(null);
    opener.current = null;
    reload();
  };

  const bannerWords = person
    ? `Reading ${owner.name}'s memories as an Admin${why ? ", including why it was flagged" : ""}. You cannot add or edit.`
    : why
      ? `Reading “${m.name}” in ${owner.name} as an Admin who is not a member, including why it was flagged. You cannot add or edit.`
      : `Reading ${owner.name}'s memories as an Admin who is not a member. You cannot add or edit.`;
  const whyHint = person
    ? "Only the owner reads this. An Admin who opens the memory reads it too, and the owner is told. You cannot clear a flag."
    : member
      ? "You read this as a maintainer. It is logged, and nobody is told. Clearing the flag keeps each one in the project's log."
      : "Maintainers and Admins who read this memory see it. Members see only the count. You cannot clear a flag.";
  // Those told because a linked memory's name is theirs (#1850) are named too, to a member Admin as well.
  const also = data.alsoTold ?? [];
  const alsoWords = also
    .filter((a) => a.names.length > 0)
    .map((a) => ` ${toldNames(a)} ${a.names.length + a.more < 2 ? "is" : "are"} told you saw the name of ${a.scope === "person" ? "one of their memories" : `a memory of ${a.whose}`}.`)
    .join("");
  const quietRead = member || (person && data.told?.names.length === 0);
  const primary =
    data.told && (person || data.told.names.length > 0)
      ? `${person ? owner.name : toldNames(data.told)} ${person || data.told.names.length + data.told.more < 2 ? "is" : "are"} told while you read, in the console and in their session${also.length > 0 ? "." : ", and a line stays afterward."}`
      : "The Admin log records it.";
  const stopLine =
    person || !member || also.length > 0 ? (
      <ReadBanner
        words={member ? `Reading ${owner.name}'s memories as a maintainer. You cannot add or edit.` : bannerWords}
        who={also.length > 0 ? `${quietRead ? "" : primary}${alsoWords} A line stays for each.`.trim() : primary}
        onStop={props.onStop}
      />
    ) : null;

  if (m.state === "deleted") {
    return (
      <>
        {back}
        <div className="page-h">
          <div>
            <h1>Purged memory</h1>
            <p className="lead">Only a record is left. It has no text and cannot be restored.</p>
          </div>
        </div>
        <div className="mm-delbar" role="region" aria-labelledby="del-h">
          <div className="mm-delh">
            <h2 id="del-h">
              <IconX />
              {(m.code && PURGE_CODE_WORDS[m.code]?.replace(/\.$/, "")) || "Purged"}
            </h2>
          </div>
          <dl className="kv">
            <Row k="Purged by">{`${m.deletedByName ?? "An Admin"}${m.deletedAt ? `, ${whenOf(m.deletedAt)}` : ""}`}</Row>
            {(m.reason || (m.code && PURGE_CODE_WORDS[m.code])) && <Row k="Reason">{m.reason || PURGE_CODE_WORDS[m.code!]}</Row>}
            <Row k="ID">
              <span className="mm-id">{m.id}</span>
            </Row>
          </dl>
          {m.code === "secret" && (
            <p className="mm-delline">
              <b>Rotate the secret.</b> Podium cannot reach files already on a person's machine.
            </p>
          )}
        </div>
      </>
    );
  }

  const trashed = m.state === "trashed";
  const project = m.project ?? (scope.kind === "project" ? scope.project : null);
  return (
    <>
      {back}
      <div className="page-h">
        <div>
          <h1 className="mono">{m.name}</h1>
          <p className="lead">{m.description}</p>
        </div>
      </div>
      {stopLine}
      {member && (
        <Panel>
          <div className="pm-note">
            <p className="hint">You are a member, so this is a maintainer's view. It is logged, with no read notice.</p>
          </div>
        </Panel>
      )}
      <p className="mm-badges">
        {person ? <span className="badge off">{`${owner.name}'s, ${project?.name ?? "Global"}`}</span> : <span className="badge soon">Project memory</span>} <StateBadge state={m.state as "active" | "flagged" | "trashed"} /> <span className="chip">{m.type}</span>
      </p>
      {trashed && (
        <div className="mm-delbar" role="region" aria-labelledby="del-h" data-testid="memory-deleted">
          <div className="mm-delh">
            <h2 id="del-h">
              <IconX />
              Deleted.{m.endsAt ? ` Gone for good on ${dayOf(m.endsAt)}.` : ""}
            </h2>
          </div>
          <p className="mm-delline">{m.trashedByName ?? "Someone"} deleted it.</p>
          {m.trashReason && <p className="mm-delline">Reason: {m.trashReason}</p>}
          <p className="hint mm-delline">{person ? `Only ${owner.name} can restore it.` : member ? "You are a maintainer: restore it in My memories. Until then agents do not get it and search does not find it." : "A maintainer can restore it. You are not one."}</p>
        </div>
      )}
      <div className="row2 mm-actrow" role="group" aria-label="Actions on this memory">
        {!trashed && (
          <button type="button" className="btn bad" aria-haspopup="dialog" data-testid="memory-delete" onClick={ask("delete")}>
            Delete…
          </button>
        )}
        <button type="button" className="btn bad" aria-haspopup="dialog" data-testid="memory-purge" onClick={ask("purge")}>
          Purge: exposed secret…
        </button>
      </div>
      <p className="hint">{person ? `This is ${owner.name}'s memory. You cannot edit it, vote on it or share it.` : member ? "A maintainer changes a project memory in My memories." : "You are not a member, so you cannot add or edit."}</p>
      {why && <FlagReasons by={why} hint={whyHint} />}
      <div className="mm-split">
        <div className="mm-stack">
          <Section id="sec-text" title="Text">
            <Panel>
              <div className="mm-pad mm-body" data-testid="memory-body">
                <Md text={m.body ?? ""} targets={targets} plain />
              </div>
              <div className="mm-acts mm-meta">
                <span className="hint">{(m.body ?? "").length.toLocaleString("en-US")} characters</span>
                <span className="hint">Changed {m.updatedAt ? dayOf(m.updatedAt) : "never"}</span>
              </div>
            </Panel>
          </Section>
          <Section id="sec-res" title="Resources" help={m.resources && m.resources.length > 0 ? undefined : "None."}>
            {m.resources && m.resources.length > 0 && (
              <Panel>
                <ul className="mm-rows" aria-label="Resources">
                  {m.resources.map((r) => (
                    <li key={r.id}>
                      <div className="mm-rmain">
                        <span className="mm-rname">{r.name}</span>
                        <span className="sub">{r.description}</span>
                      </div>
                      <div className="mm-rbody mm-body">
                        <Md text={r.content} targets={targets} plain />
                      </div>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </Section>
          <Section id="sec-hist" title="History" help="Each change is a version. An older version is part of the same read.">
            <Panel>
              <ul className="mm-rows" aria-label="Versions">
                {(data.versions ?? []).map((v) => (
                  <li key={v.id}>
                    <div>
                      <b>{v.current ? "Current version" : "Earlier version"}</b>
                      <span className="sub">{`${v.authorName ?? v.authorKind}, ${whenOf(v.t)}`}</span>
                    </div>
                  </li>
                ))}
              </ul>
            </Panel>
          </Section>
          {!person && project && (
            <Section id="sec-log" title="Log" help={member ? "Every touch of this memory, never its text." : "Reading the log is a told read of its own."}>
              <Panel>
                <MemoryLog api={api} id={m.id} project={project} member={member} onLocked={onLocked} />
              </Panel>
            </Section>
          )}
        </div>
        <div className="mm-stack mm-aside">
          <Section id="sec-det" title="Details">
            <Panel>
              <dl className="kv mm-pad">
                {person ? <Row k="Owner">{owner.name}</Row> : <Row k="Project">{owner.name}</Row>}
                {person && <Row k="Project">{project?.name ?? "Global"}</Row>}
                <Row k="Type">{m.type}</Row>
                <Row k="Written by">{m.writtenByName ?? "Unknown"}</Row>
                {member && m.weight !== undefined && <Row k="Weight">{m.weight.toFixed(1)}</Row>}
                <Row k="Tags">
                  {(m.tags ?? []).length === 0 ? (
                    "None"
                  ) : (
                    <span className="mm-tags">
                      {(m.tags ?? []).map((t) => (
                        <span key={t} className="chip mm-tag">
                          {t}
                        </span>
                      ))}
                    </span>
                  )}
                </Row>
                {m.updatedAt !== undefined && <Row k="Changed">{dayOf(m.updatedAt)}</Row>}
                <Row k="ID">
                  <span className="mm-id">{m.id}</span>
                </Row>
              </dl>
            </Panel>
          </Section>
        </div>
      </div>
      {removing && (
        <RemoveMemory
          api={api}
          id={m.id}
          name={m.name ?? "this memory"}
          purge={removing === "purge"}
          owner={{ kind: person ? "person" : "project", name: owner.name }}
          member={member}
          told={data.told}
          onClose={close}
          onDone={done(removing === "purge")}
          onLocked={onLocked}
        />
      )}
    </>
  );
}
