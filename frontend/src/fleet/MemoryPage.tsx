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
import { IconBack, IconCheck, IconCritical, IconPin, IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { agoOf, ChatRemovedBadge, codeOf, dayOf, daysLeft, deletedBy, deletedWhy, FlagReasons, hashOf, plural, raiseDeleted, raiseRestored, refusalOf, restoreTip, ScopeBadge, StateBadge, useLive, Weight } from "./memoriesView";
import { diffLines, TextDiff, type DiffLine } from "./requestParts";
import { Tip } from "./components/Tip";
import { sayStatus } from "./components/noticeStore";
import { OFFER_ACT_WORDS, PIN_ACT_WORDS, whenOf } from "./recordLines";
import { chatThreadHash } from "../route";
import { OfferDialog, tellOf } from "./OfferPages";
import { useOpenConflicts } from "./SyncPages";
import { offersApi, syncApi, type MemoriesApi, type MemoryDetail, type MemoryLogEntry, type MemoryLogPage, type OffersApi, type RequestsApi, type SyncApi } from "./respondApi";
import type { ProjectInfo } from "./MemoryList";
import { AskToMaintain, decidersOf, NoMaintainerBar, useProjectState } from "./ProjectState";
import { decidePhrase, toldPhrase } from "./requestParts";
import { ClearFlagsDialog, FlagDialog, SubmitToProject, SuggestChange } from "./RequestForms";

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
  // What a pin did (#1515), in the one list the project's record uses too.
  ...PIN_ACT_WORDS,
  ...OFFER_ACT_WORDS,
};

const tagsOf = (text: string): string[] => [...new Set(text.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean))];

export function MemoryPage({ api, requests, offers = offersApi, sync = syncApi, id, me, projects, rev, now, onGone }: { api: MemoriesApi; requests?: RequestsApi; offers?: OffersApi; sync?: SyncApi; id: string; me: number | null; projects: ProjectInfo[]; rev: number; now: number; onGone: () => void }) {
  const [data, setData] = useState<MemoryDetail | null>(null);
  const [dialog, setDialog] = useState<"flag" | "clear" | "submit" | "offer" | null>(null);
  const [err, setErr] = useState("");
  const [fail, setFail] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: "", description: "", type: "feedback", body: "", tags: "" });
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [shown, setShown] = useState<{ id: string; body: string; name: string; authorName: string; t: number } | null>(null);
  /** Compare the two (#1679): the deleted memory against the living one that replaces it. */
  const [compare, setCompare] = useState<{ name: string; lines: DiffLine[] } | null>(null);
  const [logOn, setLogOn] = useState(false);
  const [log, setLog] = useState<MemoryLogPage | null>(null);
  const [logErr, setLogErr] = useState("");
  const [logPage, setLogPage] = useState(1);
  const [logSize, setLogSize] = useState(25);
  const [said, setSaid] = useState("");
  /** The version a sync merged by itself, until the person looks at it (#1411, SPEC 13.5): the notice is about that version, so a memory that moved on carries none. */
  const [merged, setMerged] = useState<string | null>(null);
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
  const loadMerge = useCallback(async () => {
    try {
      setMerged((await sync.merges()).merges.find((x) => x.memoryId === id)?.versionId ?? null);
    } catch {
      // A notice that cannot be read is not shown; the memory is.
      setMerged(null);
    }
  }, [sync, id]);
  useLive(rev, loadMerge, id);
  // A sync found the file and this memory both changed (#1677): the page says so and goes to the conflict.
  const conflict = useOpenConflicts(sync, rev).get(id) ?? null;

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
  // A memory pinned and shared in a conversation is read by its members and changed by its owner alone (#1515); an older server sends no `mine`.
  const own = m?.kind === "personal" && m.mine !== false;
  // A pinned memory cannot be deleted until the message is unpinned (#1515).
  const held = m?.heldByPin === true;
  const heldWords = `This memory is pinned in ${m?.sourceWhere ?? "a chat"}. Unpin the message to delete the memory.`;
  const trashed = m?.state === "trashed";
  // A project memory belongs to its project: a maintainer manages it, and a member reads it, votes, flags it and asks for a change (#1404).
  const projectState = useProjectState(requests, m?.kind === "project" ? (m.project?.id ?? null) : null, rev);
  const ps = projectState.state;
  const shared = m?.kind === "project" && !trashed;
  const maintains = shared && (ps ? ps.you.actsAsMaintainer : projects.some((p) => p.id === m?.project?.id && p.maintainer));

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

  const compareTheTwo = async () => {
    if (!m.duplicateOf) return;
    try {
      const other = (await api.get(m.duplicateOf.id)).memory;
      setCompare({ name: other.name, lines: diffLines(m.body.split("\n"), other.body.split("\n")) });
    } catch (e) {
      setFail(refusalOf(e));
    }
  };
  const restoreNow = () =>
    void act(async () => {
      await api.restore(m.id);
      raiseRestored(m, m.project?.name ?? "Global", true);
    });
  const back = trashed ? hashOf({ view: "trash" }) : m.project ? hashOf({ view: "project", id: m.project.id }) : hashOf({ view: "global" });
  // The memory's own answer says how many different people flagged it (to every reader) and the limit that hides a project memory; a maintainer also reads who and when. A member never reaches a hidden memory.
  const flaggers = data.flags;
  const hidden = m.kind === "project" && data.flags >= data.flagsToHide;
  const versionNumber = data.versions.length;
  const currentVersion = data.versions.find((v) => v.current);
  const decides = decidePhrase(decidersOf(ps), ps?.noMaintainer);
  const told = toldPhrase(decidersOf(ps), ps?.noMaintainer);
  const memoryForRequest = { id: m.id, name: m.name, description: m.description, type: m.type, body: m.body, tags: m.tags, version: m.version };
  const done = (words: string) => {
    setDialog(null);
    setSaid(words);
    void reload();
  };
  const mine = data.votes.mine;
  const movable = projects.filter((p) => p.id !== m.project?.id);
  const who = (e: MemoryLogEntry): string => (e.agentName ? `${e.agentName}, an agent` : e.personId !== null && e.personId === me ? "You, in the console" : "A person");

  return (
    <>
      <a className="back mm-backrow" href={back}>
        <IconBack /> {trashed ? "All recently deleted" : (m.project?.name ?? "Global")}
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
        <div className="mm-delbar" role="region" aria-labelledby="del-h">
          <div className="mm-delh">
            <h2 id="del-h">
              <IconCritical />
              Deleted. Gone for good on {dayOf(m.endsAt)}, in {daysLeft(m.endsAt, now)}.
            </h2>
            <div className="row2">
              <Tip bare text={restoreTip(m.project?.name ?? "Global", m.trashedByKind, true)}>
                {(tip) => (
                  <button type="button" className="btn pri" disabled={busy} aria-describedby={tip} onClick={restoreNow}>
                    Restore
                  </button>
                )}
              </Tip>
              <a className="btn" href={back}>
                Back to Recently deleted
              </a>
            </div>
          </div>
          <p className="mm-delline">
            {deletedBy(m.trashedByKind, m.trashedByName)} deleted it on {whenOf(m.trashedAt ?? now)}. <b>Why:</b> {deletedWhy(m.trashedByKind, m.trashReason)}
            {m.duplicateOf && (
              <>
                {" "}
                It duplicates{" "}
                <a className="mm-open" href={hashOf({ view: "memory", id: m.duplicateOf.id })}>
                  {m.duplicateOf.name}
                </a>
                .{" "}
                <button type="button" className="btn sm" aria-haspopup="dialog" onClick={() => void compareTheTwo()}>
                  Compare the two
                </button>
              </>
            )}
          </p>
          <p className="mm-delline hint">Until then agents do not get it and search does not find it. After that its text and every version are purged.</p>
        </div>
      )}
      <div className="page-h">
        <div>
          <h1 className="mono">{m.name}</h1>
          <p className="lead">{m.description}</p>
          <p className="mm-badges">
            <ScopeBadge kind={m.kind} /> <StateBadge state={m.state} flaggers={flaggers > 0 ? flaggers : undefined} hidden={hidden} flaggedBy={data.flaggedBy} conflict={conflict !== null} /> <span className="badge off">{m.type}</span>
            {m.kind === "project" && <span className="chip">Version {versionNumber}</span>}
            {m.pinned && (
              <span className="badge off">
                <IconPin /> Pinned
              </span>
            )}
          </p>
        </div>
      </div>
      {m.kind === "personal" && merged !== null && merged === m.version && !trashed && (
        <div className="warnbar" role="status" data-testid="merge-notice">
          <span className="tx">
            <b>Merged automatically.</b> A sync combined an edit made in a memory file with a change made here. The two edits touched different lines, but they can still disagree in meaning, so read the text below. The version before it is in the history.
          </span>
          <button type="button" className="btn sm" disabled={busy} onClick={() => void act(async () => { await sync.mergeSeen(m.id); setMerged(null); }, "Noted. The notice is gone.")}>
            I have looked at it
          </button>
        </div>
      )}
      {conflict && !trashed && (
        <div className="warnbar" role="status" data-testid="conflict-bar">
          <span className="tx">
            <b>A sync found a conflict.</b> The file on {conflict.machine} and this memory both changed. Agents get the version here until you choose.
          </span>
          <a className="btn sm" href={hashOf({ view: "conflicts", id: conflict.id })}>
            Resolve the conflict
          </a>
        </div>
      )}
      {shared && ps && <NoMaintainerBar state={ps} />}
      {maintains && hidden && (
        <div className="warnbar" role="status" data-testid="hidden-bar">
          <span className="tx">
            <b>Hidden from members and agents.</b> {plural(flaggers, "different person", "different people")} flagged it. Maintainers were told each time. It stays hidden until you clear the flags. Clearing them does not change the memory.
          </span>
        </div>
      )}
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
      {data.flaggedBy && data.flaggedBy.length > 0 && (
        <FlagReasons
          by={data.flaggedBy}
          hint={m.kind === "personal" ? "Only you read this. An Admin who is not a member of a project can read it too, and you are told when one does." : "Maintainers read this. Members see only the count. Clearing the flags keeps each one in the project log."}
        />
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
                    {requests && (projects.length > 0 || m.project !== null) && (
                      <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={(e) => ((dialogOpener.current = e.currentTarget), setDialog("submit"))}>
                        Submit to a project…
                      </button>
                    )}
                    {m.project !== null ? (
                      <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" data-testid="memory-offer" onClick={(e) => ((dialogOpener.current = e.currentTarget), setDialog("offer"))}>
                        Offer to a member…
                      </button>
                    ) : (
                      <span className="hint" data-testid="memory-offer-global">
                        A Global memory cannot be offered, because it is about you.
                      </span>
                    )}
                    {/* Off while pinned (#1515): aria-disabled, so it stays in the tab order and its reason, in words beside it, is read with it; `disabled` only while a change is on its way. */}
                    <button
                      type="button"
                      className="btn bad"
                      disabled={busy && !held}
                      aria-haspopup="dialog"
                      aria-disabled={held ? true : undefined}
                      aria-describedby={held ? "mm-del-why" : undefined}
                      data-testid="memory-delete"
                      onClick={(e) => {
                        if (held) return void setSaid(heldWords);
                        dialogOpener.current = e.currentTarget;
                        setAsking(true);
                      }}
                    >
                      Delete…
                    </button>
                    {held && (
                      <span className="hint" id="mm-del-why" data-testid="memory-delete-why">
                        {heldWords}
                      </span>
                    )}
                  </>
                )}
                {maintains && (
                  <>
                    {(flaggers > 0 || m.state === "flagged") && (
                      <button type="button" className={hidden ? "btn pri" : "btn"} disabled={busy} aria-haspopup="dialog" onClick={(e) => ((dialogOpener.current = e.currentTarget), setDialog("clear"))}>
                        Clear flags
                      </button>
                    )}
                    <button type="button" className="btn" onClick={startEdit} disabled={busy}>
                      Edit
                    </button>
                    <button
                      type="button"
                      className="btn bad"
                      disabled={busy}
                      aria-haspopup="dialog"
                      aria-disabled={held ? true : undefined}
                      title={held ? heldWords : undefined}
                      data-testid="memory-delete"
                      onClick={(e) => {
                        if (held) return void setSaid(heldWords);
                        dialogOpener.current = e.currentTarget;
                        setAsking(true);
                      }}
                    >
                      Remove…
                    </button>
                    {flaggers > 0 && <span className="hint mm-nomargin">The people who flagged it are in the flag count's tip and the Project log.</span>}
                  </>
                )}
                {shared && !maintains && !requests && <span className="hint">A project memory. A change to it is a request to its maintainers.</span>}
                {shared && !maintains && requests && m.project && (
                  <>
                    <SuggestChange
                      requests={requests}
                      memories={api}
                      projectId={m.project.id}
                      projectName={m.project.name}
                      memory={memoryForRequest}
                      versionNumber={versionNumber}
                      latest={currentVersion ? { by: currentVersion.authorName, ago: agoOf(currentVersion.t, now) === "today" ? "today" : agoOf(currentVersion.t, now) } : undefined}
                      decides={decides}
                      onSent={done}
                    />
                    <button type="button" className="btn bad" disabled={busy} aria-haspopup="dialog" onClick={(e) => ((dialogOpener.current = e.currentTarget), setDialog("flag"))}>
                      <IconWarn /> Flag…
                    </button>
                    {ps && <AskToMaintain api={requests} state={ps} onChanged={projectState.set} onSaid={setSaid} />}
                  </>
                )}
              </div>
            )}
          </Panel>

          {m.source && <SourcePanel m={m} me={me} />}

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

          {!trashed && (
            <Panel>
              <div className="mm-pad">
                <h2 className="mm-h3">Votes</h2>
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
              </div>
            </Panel>
          )}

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
              {m.kind === "project" && <Row k="Owner">None. It belongs to {m.project?.name ?? "the project"}.</Row>}
              {m.kind === "project" && ps && <Row k="Maintainers">{ps.maintainers.count === 0 ? "None" : ps.maintainers.names.join(", ")}</Row>}
              {m.kind === "project" && <Row k="Version">{versionNumber}</Row>}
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
        <Modal titleId="del-title" title={m.kind === "project" ? "Remove this memory?" : "Delete this memory?"} role="alertdialog" describedBy="del-desc" className="sm" wrapClass="adminv" onClose={() => (setAsking(false), dialogOpener.current?.focus())}>
          <div className="sbody">
            <p id="del-desc" className="mm-q">
              “{m.name}” moves to Recently deleted.{" "}
              {m.kind === "project" ? "Members and agents do not find it, and the project's log keeps who removed it." : "You can restore it for 30 days, and after that it is gone for good. Agents do not find it meanwhile."}
            </p>
          </div>
          <div className="sfoot row2">
            <button
              type="button"
              className="btn bad"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const gone = await api.remove(m.id, m.version);
                  setAsking(false);
                  raiseDeleted(m, gone.endsAt ?? null, () => void api.restore(m.id).then(() => raiseRestored(m, m.project?.name ?? "Global"), (e) => sayStatus(refusalOf(e))));
                  if (m.kind === "project") window.location.hash = back;
                  else onGone();
                })
              }
            >
              {m.kind === "project" ? "Remove" : "Delete"}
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
      {dialog === "flag" && requests && (
        <FlagDialog memories={api} memory={{ id: m.id, name: m.name }} told={told} limit={ps?.limits.flagsToHide} onClose={() => (setDialog(null), dialogOpener.current?.focus())} onDone={done} />
      )}
      {dialog === "offer" && m.project && (
        <OfferDialog
          api={offers}
          memory={{ id: m.id, name: m.name, version: m.version, projectId: m.project.id, projectName: m.project.name }}
          onClose={() => (setDialog(null), dialogOpener.current?.focus())}
          onDone={(to) => (setDialog(null), tellOf(`offered-${m.id}`, `Offered to ${to}`, `${to} has a copy of this version in their Inbox for 30 days.`, { label: "See sent offers", href: hashOf({ view: "inbox", sent: true }) }))}
        />
      )}
      {dialog === "clear" && <ClearFlagsDialog memories={api} memory={{ id: m.id, name: m.name }} onClose={() => (setDialog(null), dialogOpener.current?.focus())} onDone={done} />}
      {dialog === "submit" && requests && (
        <SubmitToProject
          requests={requests}
          memory={{ id: m.id, name: m.name, body: m.body, version: m.version, project: m.project }}
          projects={projects.map((p) => ({ id: p.id, name: p.name }))}
          onClose={() => (setDialog(null), dialogOpener.current?.focus())}
          onSent={done}
        />
      )}
      {compare && m.duplicateOf && (
        <Modal titleId="cmp-title" title="Compare the two memories" sub={`${m.name} (deleted) and ${compare.name}`} className="sm mm-wide" wrapClass="adminv" onClose={() => setCompare(null)}>
          <div className="sbody">
            <p className="hint">
              Red is only in the deleted memory. Green is only in {compare.name}, which stays.
            </p>
            <TextDiff lines={compare.lines} label="The deleted memory against the one that stays" />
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

/**
 * The Source panel (#1515, the board's "The page, while pinned" and "After the chat is removed"): the pinned message's conversation, who pinned it and when, a way to open it, and Chat removed with
 * its date once the conversation went. Never the message's text. A reader the server tells nothing of the place (#1647: they do not read the conversation) is told only that it came from a pin.
 */
function SourcePanel({ m, me }: { m: MemoryDetail["memory"]; me: number | null }) {
  const s = m.source!;
  const removed = s.removedAt !== null;
  const seen = m.sourceWhere !== undefined && typeof s.thread === "string";
  const help = m.heldByPin ? "Where this memory came from. It is pinned, so the pin and the memory live and end together." : removed ? "Where this memory came from. The conversation is gone, so nothing pins it any more." : "Where this memory came from.";
  // While it is pinned the server names the pinner; after, the memory's own owner pinned it or was given it.
  const by = m.pinnedBy ? `${m.pinnedBy.id !== null && m.pinnedBy.id === me ? "You" : m.pinnedBy.name}, ${whenOf(m.pinnedBy.at)}` : m.mine !== false && m.kind === "personal" && typeof s.at === "number" ? `You, ${whenOf(s.at)}` : null;
  return (
    <section className="asec" aria-labelledby="mm-src-h" data-testid="memory-source-panel">
      <div className="asec-h">
        <div>
          <h2 id="mm-src-h">Source</h2>
          <p className="hint">{help}</p>
        </div>
      </div>
      <Panel>
        <dl className="kv mm-pad">
          <Row k="Made from">
            {seen ? `A pinned message in ${m.sourceWhere}` : "A pinned message in a conversation you do not read"}
            {m.shared ? ". Its members read it" : ""}
          </Row>
          {removed && (
            <Row k="Status">
              <ChatRemovedBadge />
            </Row>
          )}
          {!removed && !m.heldByPin && <Row k="Status">No longer pinned</Row>}
          {seen && by !== null && <Row k="Pinned by">{by}</Row>}
          {removed && <Row k="Released">{whenOf(s.removedAt!)}, when the conversation was deleted for good</Row>}
          {seen && !removed && (
            <Row k="The message">
              <a className="btn sm" href={chatThreadHash(s.thread!, s.at ?? 0, m.sourceWhere!)} data-testid="memory-open-message">
                Open the message
              </a>
            </Row>
          )}
        </dl>
      </Panel>
    </section>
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
