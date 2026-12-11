// One memory in My memories (#1402, mockup/podium-my-memories.html "a memory's page"): its text, resources, tags, links, history, votes, when it was last checked and its log. A person edits, votes on, checks, pins, moves and
// deletes their own memory; a project memory is read here, and a change to it is a request to its maintainers. Every edit and delete sends the version the person saw, so a memory an agent changed meanwhile is refused and
// shown again, never overwritten. The text of a memory is data: it is drawn as text nodes and never as markup. While an Admin reads a memory the red notice says who, and the page asks again when the stream's counter moves.
import { useCallback, useRef, useState, type ReactNode } from "react";
import "./admin/admin.css";
import "./chat.css";
import "./myMemories.css";
import { Pager } from "./admin/Pager";
import { Panel } from "./admin/Page";
import { ChEye } from "./components/ChatIcons";
import { IconBack, IconCheck, IconPin } from "./components/Icons";
import { Modal } from "./components/Modal";
import { agoOf, codeOf, dayOf, daysLeft, hashOf, plural, refusalOf, ScopeBadge, StateBadge, useLive, Weight } from "./memoriesView";
import type { MemoriesApi, MemoryDetail, MemoryLogEntry, MemoryLogPage } from "./respondApi";
import type { ProjectInfo } from "./MemoryList";

const REASONS = [
  ["up", "Up", "It was right and useful."],
  ["wrong", "Wrong", "It is not true."],
  ["outdated", "Outdated", "It was true once."],
  ["unsafe", "Unsafe", "Following it is risky. This also flags the memory."],
] as const;
const TYPES = ["user", "feedback", "project", "reference"] as const;
const ACT_WORDS: Record<string, string> = {
  create: "Created", change: "Changed", open: "Opened", vote: "Voted on", flag: "Flagged", delete: "Moved to Recently deleted", purge: "Purged", link: "Linked", request: "Asked for a change to", approval: "Approved a change to", rejection: "Rejected a change to",
  search: "Searched", "session-load": "Loaded a session with",
};

const tagsOf = (text: string): string[] => [...new Set(text.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))];

export function MemoryPage({ api, id, me, projects, rev, now, onGone }: { api: MemoriesApi; id: string; me: number | null; projects: ProjectInfo[]; rev: number; now: number; onGone: () => void }) {
  const [data, setData] = useState<MemoryDetail | null>(null);
  const [err, setErr] = useState("");
  const [fail, setFail] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", type: "feedback", body: "", tags: "" });
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [shown, setShown] = useState<{ id: string; body: string; name: string; authorName: string; t: number } | null>(null);
  const [logOn, setLogOn] = useState(false);
  const [log, setLog] = useState<MemoryLogPage | null>(null);
  const [logErr, setLogErr] = useState("");
  const [logPage, setLogPage] = useState(1);
  const [logSize, setLogSize] = useState(25);
  const [said, setSaid] = useState("");
  const dialogOpener = useRef<HTMLElement | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await api.get(id);
      // What a person is typing is theirs: a change from an agent does not overwrite the form, and the save says so when the version is older.
      setData(d);
      setErr("");
    } catch (e) {
      if (codeOf(e) === "not-found") {
        setData(null);
        setErr("This memory is not there any more, or it is not yours to read.");
      } else setErr(refusalOf(e));
    }
  }, [api, id]);
  const reload = useLive(rev, load, id);

  const loadLog = useCallback(async () => {
    if (!logOn) return;
    try {
      setLog(await api.log(id, logPage, logSize));
      setLogErr("");
    } catch (e) {
      setLog(null);
      setLogErr(codeOf(e) === "not-a-maintainer" ? "The log of a project memory is for the project's maintainers." : refusalOf(e));
    }
  }, [api, id, logOn, logPage, logSize]);
  useLive(rev, loadLog, `${id}|${logOn}|${logPage}|${logSize}`);

  const m = data?.memory;
  const own = m?.kind === "personal";
  const trashed = m?.state === "trashed";

  const act = async (what: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setFail("");
    setSaid("");
    try {
      await what();
      if (done) setSaid(done);
      await reload();
    } catch (e) {
      setFail(codeOf(e) === "version-mismatch" ? "An agent or another tab changed this memory after you opened it. It is shown again below; make your change to this version." : refusalOf(e));
      await reload();
    } finally {
      setBusy(false);
    }
  };

  const startEdit = () => {
    if (!m) return;
    setForm({ name: m.name, description: m.description, type: m.type, body: m.body, tags: m.tags.join(", ") });
    setEditing(true);
    setSaid("");
  };
  const save = () => {
    if (!m) return;
    void act(async () => {
      await api.edit(m.id, { version: m.version, name: form.name, description: form.description, type: form.type, body: form.body, tags: tagsOf(form.tags) });
      setEditing(false);
    }, "Saved. Agents get the new version.");
  };

  const showVersion = async (versionId: string) => {
    try {
      const v = (await api.version(id, versionId)).version;
      setShown({ id: v.id, body: v.body, name: v.name, authorName: v.authorName, t: v.t });
    } catch (e) {
      setFail(refusalOf(e));
    }
  };

  if (err && !data)
    return (
      <>
        <h1 className="vh">Memory</h1>
        <a className="back" href={hashOf({ view: "overview" })}>
          <IconBack /> My memories
        </a>
        <div className="errbox" role="alert">
          {err}
        </div>
      </>
    );
  if (!data || !m)
    return (
      <>
        <h1 className="vh">Memory</h1>
        <p className="hint mm-pad">Loading…</p>
      </>
    );

  const back = m.project ? hashOf({ view: "project", id: m.project.id }) : hashOf({ view: "global" });
  const mine = data.votes.mine;
  const movable = projects.filter((p) => p.id !== m.project?.id);
  const who = (e: MemoryLogEntry): string => (e.agentName ? `${e.agentName}, an agent` : e.personId !== null && e.personId === me ? "You, in the console" : "A person");

  return (
    <>
      <a className="back mm-backrow" href={back}>
        <IconBack /> {m.project?.name ?? "Global"}
      </a>
      {data.adminReading.length > 0 && (
        <div className="read-notes above">
          <div className="ch-nav ro crit" role="status" data-testid="memory-reading-notice">
            <ChEye />
            <span>
              <b>{data.adminReading.map((r) => `${r.admin} (an Admin, not a member)`).join(" and ")} {data.adminReading.length > 1 ? "are" : "is"} reading this memory.</b> You are told because it is read without your being asked. The notice clears about 30 seconds after the reading stops.
            </span>
          </div>
        </div>
      )}
      {trashed && m.endsAt !== undefined && (
        <div className="mm-delbar" role="region" aria-label="Deleted">
          <div className="mm-delh">
            <h2 id="del-h">
              Deleted. Gone for good on {dayOf(m.endsAt)}, in {daysLeft(m.endsAt, now)}.
            </h2>
            <button type="button" className="btn pri" disabled={busy} onClick={() => void act(async () => { await api.restore(m.id); }, "Restored.")}>
              Restore
            </button>
          </div>
          <p className="mm-delline hint">
            {m.trashedByName ?? "Someone"} deleted it {agoOf(m.trashedAt ?? now, now)}. Until then you can restore it, and agents do not find it.
          </p>
          {m.trashReason && <p className="mm-delline hint">Reason: {m.trashReason}</p>}
        </div>
      )}
      <div className="page-h">
        <div>
          <h1 className="mono">{m.name}</h1>
          <p className="lead">{m.description}</p>
          <p className="mm-badges">
            <ScopeBadge kind={m.kind} /> <StateBadge state={m.state} /> <span className="badge off">{m.type}</span>
            {m.pinned && (
              <span className="badge off">
                <IconPin /> Pinned
              </span>
            )}
          </p>
        </div>
      </div>
      {said && (
        <p className="hint" role="status">
          {said}
        </p>
      )}
      {fail && (
        <div className="errbox" role="alert">
          {fail}
        </div>
      )}
      <div className="mm-split">
        <div className="mm-stack">
          <Panel>
            {editing ? (
              <form className="mm-pad" onSubmit={(e) => (e.preventDefault(), save())} aria-label="Edit this memory">
                <div className="f">
                  <label htmlFor="e-name">Title</label>
                  <input id="e-name" className="field" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                </div>
                <div className="f mm-gap">
                  <label htmlFor="e-desc">Description</label>
                  <input id="e-desc" className="field" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                </div>
                <div className="f mm-gap">
                  <label htmlFor="e-type">Type</label>
                  <select id="e-type" className="field mm-short" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
                    {TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="f mm-gap">
                  <label htmlFor="e-body">Text</label>
                  <textarea id="e-body" className="field mm-tall" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} />
                </div>
                <div className="f mm-gap">
                  <label htmlFor="e-tags">Tags</label>
                  <input id="e-tags" className="field" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} aria-describedby="e-tags-h" />
                  <span className="hint" id="e-tags-h">
                    Separated by commas. A tag is lowercase letters, digits and hyphens.
                  </span>
                </div>
                <div className="row2 mm-gap">
                  <button type="submit" className="btn pri" disabled={busy}>
                    Save
                  </button>
                  <button type="button" className="btn" onClick={() => setEditing(false)}>
                    Cancel
                  </button>
                  <span className="hint">The version you opened is sent with the save. If an agent changed the memory meanwhile, nothing is overwritten.</span>
                </div>
              </form>
            ) : (
              <div className="mm-body mm-pad" data-testid="memory-body">
                {m.body.split(/\n{2,}/).map((p, i) => (
                  <p key={i} className="mm-text0">
                    {p}
                  </p>
                ))}
              </div>
            )}
            {!editing && (
              <div className="mm-acts mm-actrow" role="group" aria-label="Actions">
                {own && !trashed && (
                  <>
                    <button type="button" className="btn" onClick={startEdit} disabled={busy}>
                      Edit
                    </button>
                    <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => { await api.checked(m.id); }, "Marked as checked.")}>
                      <IconCheck /> Mark as checked
                    </button>
                    <button type="button" className="btn" disabled={busy} aria-pressed={m.pinned} onClick={() => void act(async () => { await api.pin(m.id, !m.pinned); }, m.pinned ? "Unpinned." : "Pinned. It leads your lists.")}>
                      <IconPin /> {m.pinned ? "Unpin" : "Pin"}
                    </button>
                    <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={(e) => ((dialogOpener.current = e.currentTarget), setMoving(true))}>
                      Change project
                    </button>
                    <button
                      type="button"
                      className="btn bad"
                      disabled={busy}
                      aria-haspopup="dialog"
                      onClick={(e) => {
                        dialogOpener.current = e.currentTarget;
                        setAsking(true);
                      }}
                    >
                      Delete…
                    </button>
                  </>
                )}
                {!own && !trashed && <span className="hint">A project memory. A change to it is a request to its maintainers.</span>}
              </div>
            )}
          </Panel>

          {m.resources.length > 0 && (
            <Panel>
              <div className="mm-pad">
                <h2 className="mm-h3">{plural(m.resources.length, "resource", "resources")}</h2>
                <ul className="mm-rows">
                  {m.resources.map((r) => (
                    <li key={r.id}>
                      <details className="mm-rbody">
                        <summary>
                          <span className="mm-rname">{r.name}</span> <span className="hint">{r.description}</span>
                        </summary>
                        <pre className="mm-text">{r.content}</pre>
                      </details>
                    </li>
                  ))}
                </ul>
              </div>
            </Panel>
          )}

          <Panel>
            <div className="mm-pad">
              <h2 className="mm-h3">Votes</h2>
              {trashed ? (
                <p className="hint">A deleted memory is not voted on.</p>
              ) : (
                <>
                  <p className="hint">
                    {mine ? `You voted ${mine.reason}.` : "You have not voted."} {plural(data.votes.events, "vote", "votes")} so far and {plural(data.votes.uses, "use", "uses")} counted.
                  </p>
                  <div className="row2 mm-actrow" role="group" aria-label="Vote">
                    {REASONS.map(([k, label, help]) => (
                      <button key={k} type="button" className="btn mm-vote" aria-pressed={mine?.reason === k} title={help} disabled={busy} onClick={() => void act(async () => { await api.vote(m.id, k); }, `You voted ${k}. The weight follows it.`)}>
                        {label}
                      </button>
                    ))}
                    {mine && (
                      <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => { await api.withdrawVote(m.id); }, "Your vote is withdrawn.")}>
                        Withdraw my vote
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </Panel>

          {data.links.length > 0 && (
            <Panel>
              <div className="mm-pad">
                <h2 className="mm-h3">Links</h2>
                <ul className="mm-rows">
                  {data.links.map((l) => (
                    <li key={l.id}>
                      <div className="mm-rmain">
                        <a className="mm-open" href={hashOf({ view: "memory", id: l.memoryId })}>
                          {l.name}
                        </a>
                        <span className="sub">
                          {l.kind === "supersedes" ? (l.direction === "to" ? "This replaces it" : "It replaces this") : "Related"}. {l.description}
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </Panel>
          )}

          <Panel>
            <div className="mm-pad">
              <h2 className="mm-h3">History</h2>
              <ul className="mm-rows">
                {data.versions.map((v) => (
                  <li key={v.id}>
                    <div className="mm-rmain">
                      <span>
                        {dayOf(v.t)} by {v.authorName} {v.authorKind === "agent" ? "(an agent)" : ""} {v.current && <span className="badge ok">Current</span>}
                      </span>
                    </div>
                    <button type="button" className="btn sm" onClick={() => void showVersion(v.id)}>
                      Read this version
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </Panel>

          <Panel>
            <div className="mm-pad">
              <h2 className="mm-h3">Log</h2>
              <p className="hint">Who has touched this memory, and when. Never any text.</p>
              {!logOn ? (
                <button type="button" className="btn" aria-expanded="false" onClick={() => setLogOn(true)}>
                  Show the log
                </button>
              ) : logErr ? (
                <p className="hint" role="status">
                  {logErr}
                </p>
              ) : !log ? (
                <p className="hint">Loading…</p>
              ) : (
                <>
                  <div className="tw2">
                    <table className="ptab mm-list" aria-label="Log of this memory" data-testid="memory-log">
                      <thead>
                        <tr>
                          <th scope="col">When</th>
                          <th scope="col">Who</th>
                          <th scope="col">What happened</th>
                        </tr>
                      </thead>
                      <tbody>
                        {log.entries.map((e) => (
                          <tr key={e.seq}>
                            <td className="mm-c" data-l="When">
                              {dayOf(e.t)}
                            </td>
                            <td className="mm-c" data-l="Who">
                              {who(e)}
                            </td>
                            <td className="name" data-l="What happened">
                              {ACT_WORDS[e.act] ?? e.act}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <Pager id="mm-log-pager" page={log.page} pageSize={log.pageSize} total={log.total} onPage={setLogPage} onSize={(s) => (setLogSize(s), setLogPage(1))} />
                </>
              )}
            </div>
          </Panel>
        </div>

        <aside className="mm-aside" aria-label="Details">
          <Panel>
            <dl className="kv mm-pad">
              <Row k="Project">{m.project?.name ?? "Global"}</Row>
              <Row k="Written by">{m.writtenByName}</Row>
              <Row k="Created">{dayOf(m.createdAt)}</Row>
              <Row k="Changed">{agoOf(m.updatedAt, now)}</Row>
              <Row k="Last used">{agoOf(m.lastUsed, now)}</Row>
              <Row k="Checked">{m.checkedAt === null ? "Never" : `${agoOf(m.checkedAt, now)}, by ${m.checkedByName ?? "someone"}`}</Row>
              <Row k="Weight">
                <Weight w={m.weight} />
              </Row>
              <Row k="Tags">
                {m.tags.length === 0 ? (
                  "None"
                ) : (
                  <span className="mm-tags">
                    {m.tags.map((t) => (
                      <span key={t} className="chip mm-tag">
                        {t}
                      </span>
                    ))}
                  </span>
                )}
              </Row>
              {m.references.length > 0 && (
                <Row k="References">
                  <span className="mm-tags">
                    {m.references.map((r, i) => (
                      <span key={i} className="chip mm-tag" title={r.kind}>
                        {r.value}
                      </span>
                    ))}
                  </span>
                </Row>
              )}
              <Row k="Id">
                <span className="mm-id">{m.id}</span>
              </Row>
            </dl>
          </Panel>
        </aside>
      </div>

      {asking && (
        <Modal titleId="del-title" title="Delete this memory?" role="alertdialog" describedBy="del-desc" className="sm" wrapClass="adminv" onClose={() => (setAsking(false), dialogOpener.current?.focus())}>
          <div className="sbody">
            <p id="del-desc" className="mm-q">
              “{m.name}” moves to Recently deleted. You can restore it for 30 days, and after that it is gone for good. Agents do not find it meanwhile.
            </p>
          </div>
          <div className="sfoot row2">
            <button type="button" className="btn bad" disabled={busy} onClick={() => void act(async () => { await api.remove(m.id, m.version); setAsking(false); onGone(); })}>
              Delete
            </button>
            <button type="button" className="btn" onClick={() => (setAsking(false), dialogOpener.current?.focus())}>
              Keep it
            </button>
          </div>
        </Modal>
      )}
      {moving && (
        <Modal titleId="mv-title" title="Change project" className="sm" wrapClass="adminv" onClose={() => (setMoving(false), dialogOpener.current?.focus())}>
          <div className="sbody">
            <p className="hint">Only the project it belongs to changes. It stays one of your own memories. A Global memory is a user or feedback memory.</p>
            <ul className="mm-rows">
              {movable.map((p) => (
                <li key={p.id}>
                  <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => { await api.move(m.id, p.id); setMoving(false); }, `Moved to ${p.name}.`)}>
                    {p.name}
                  </button>
                </li>
              ))}
              {m.project !== null && (
                <li>
                  <button type="button" className="btn" disabled={busy} onClick={() => void act(async () => { await api.move(m.id, null); setMoving(false); }, "Moved to Global.")}>
                    Global
                  </button>
                </li>
              )}
            </ul>
          </div>
        </Modal>
      )}
      {shown && (
        <Modal titleId="ver-title" title={shown.name} sub={`The version of ${dayOf(shown.t)} by ${shown.authorName}`} className="sm mm-wide" wrapClass="adminv" onClose={() => setShown(null)}>
          <div className="sbody">
            <pre className="mm-text" data-testid="version-text">
              {shown.body}
            </pre>
          </div>
        </Modal>
      )}
    </>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="kvrow">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}
