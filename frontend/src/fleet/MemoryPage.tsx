// One memory in My memories (#1402, #1675, mockup/podium-align-my-memories.html sections 12 to 17, 33 and 34, and podium-align-project-requests.html sheets 1, 2 and 6): its header, notices, action row with the votes at the
// right, its text as Markdown, resources, history, log, tags, details and linked memories. A person edits, votes on, checks, pins, moves and deletes their own memory; a project memory is read here, and a change to it is
// a request to its maintainers. Every edit and delete sends the version the person saw, so a memory an agent changed meanwhile is refused and shown again, never overwritten. The text of a memory is data: it is drawn as
// text nodes and never as markup. While an Admin reads a memory the red notice says who, and the page asks again when the stream's counter moves. What a change did is told in the lower-right notices, never in loose text.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./admin/admin.css";
import "./chat.css";
import "./myMemories.css";
import { Panel, Section } from "./admin/Page";
import { ChEye } from "./components/ChatIcons";
import { IconBack, IconCritical, IconDown, IconInfo, IconPin, IconUp, IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { Tip } from "./components/Tip";
import { agoOf, ChatRemovedBadge, codeOf, dayOf, daysLeft, deletedBy, deletedWhy, FlagReasons, hashOf, plural, raiseDeleted, raiseRestored, raiseSaid, refusalOf, restoreTip, StateBadge, useLive, Weight } from "./memoriesView";
import { chatThreadHash } from "../route";
import { ShareDialog, VoteDownDialog } from "./MemoryListDialogs";
import { ListScopeBadge, TagField } from "./MemoryListParts";
import { DeleteMemoryDialog, MoveDialog, RestoreVersionDialog } from "./MemoryPageDialogs";
import { Count, checkEdit, EditForm, HistorySection, LIMIT, LinkedSection, LogSection, ResourcesSection, Row, votesWords, type EditState } from "./MemorySections";
import { Md, targetsOf, toIds, toNames, Marked } from "./MemoryText";
import { VersionDialog } from "./MemoryVersions";
import { OFFER_ACT_WORDS, PIN_ACT_WORDS, whenOf } from "./recordLines";
import { diffLines, TextDiff, decidePhrase, toldPhrase, type DiffLine } from "./requestParts";
import { offersApi, syncApi, type MemoriesApi, type MemoryDetail, type MemoryListRow, type MemoryLogEntry, type MemoryLogPage, type OffersApi, type RequestsApi, type SyncApi } from "./respondApi";
import { useOpenConflicts } from "./SyncPages";
import type { ProjectInfo } from "./MemoryList";
import { AskToMaintain, decidersOf, NoMaintainerBar, useProjectState } from "./ProjectState";
import { ClearFlagDialog, FlagDialog, SubmitToProject, SuggestChange } from "./RequestForms";
import { clearMarks, marksOf } from "./searchMarks";

const TYPES = ["user", "feedback", "project", "reference"] as const;
const ACT_WORDS: Record<string, string> = {
  create: "Created",
  change: "Changed",
  open: "Opened",
  vote: "Voted on",
  flag: "Flagged",
  unflag: "Cleared the flag on",
  "flag-clear": "Cleared the flag on",
  "flags-clear": "Cleared the flags on",
  delete: "Moved to Recently deleted",
  purge: "Purged",
  link: "Linked",
  request: "Asked for a change to",
  approval: "Approved a change to",
  rejection: "Rejected a change to",
  search: "Searched",
  "session-load": "Loaded a session with",
  // What a pin did (#1515), in the one list the project's record uses too.
  ...PIN_ACT_WORDS,
  ...OFFER_ACT_WORDS,
};

/** A sentence the forms say when they are done ("Flagged. Maria is told."): its first sentence is the notice's title and the rest its text. */
const sayWords = (words: string): { title: string; text: string } => {
  const i = words.indexOf(". ");
  return i < 0 ? { title: words.replace(/\.$/, ""), text: "" } : { title: words.slice(0, i), text: words.slice(i + 2) };
};

/** The one place a person's votes on a memory are said, by id, so a second press replaces the first card. */
const VOTE_CARD = "memory-vote";

/** The acts whose words are a whole line already (a pin, an offer); every other act has the memory's name after it. */
const WHOLE: ReadonlySet<string> = new Set([...Object.keys(PIN_ACT_WORDS), ...Object.keys(OFFER_ACT_WORDS)]);

export function MemoryPage({ api, requests, offers = offersApi, sync = syncApi, id, me, projects, rev, now, onGone }: { api: MemoriesApi; requests?: RequestsApi; offers?: OffersApi; sync?: SyncApi; id: string; me: number | null; projects: ProjectInfo[]; rev: number; now: number; onGone: () => void }) {
  const [data, setData] = useState<MemoryDetail | null>(null);
  const [dialog, setDialog] = useState<"flag" | "clear" | "clear-mine" | "share" | "submit" | "down" | "move" | "delete" | null>(null);
  const [err, setErr] = useState("");
  const [fail, setFail] = useState("");
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState<EditState | null>(null);
  /** Compare the two (#1679): the deleted memory against the living one that replaces it. */
  const [compare, setCompare] = useState<{ name: string; lines: DiffLine[] } | null>(null);
  const [log, setLog] = useState<MemoryLogPage | null>(null);
  const [logErr, setLogErr] = useState("");
  const [logPage, setLogPage] = useState(1);
  const [logSize, setLogSize] = useState(25);
  const [rows, setRows] = useState<MemoryListRow[]>([]);
  const [shownVersion, setShownVersion] = useState<{ id: string; mode: "text" | "diff" } | null>(null);
  const [restoring, setRestoring] = useState<{ id: string; t: number } | null>(null);
  const [marks, setMarks] = useState<string[]>(() => marksOf(id));
  /** The version a sync merged by itself, until the person looks at it (#1411, SPEC 13.5): the notice is about that version, so a memory that moved on carries none. */
  const [merged, setMerged] = useState<string | null>(null);
  const dialogOpener = useRef<HTMLElement | null>(null);
  const firstField = useRef<HTMLInputElement | null>(null);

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

  const m = data?.memory;
  // The memories of its project, for the tag editor's counts, the link picker and the links in the text.
  const projectKey = m ? (m.project ? m.project.id : "global") : null;
  const loadRows = useCallback(async () => {
    if (projectKey === null) return;
    try {
      setRows((await api.listAll({ project: projectKey })).rows);
    } catch {
      // The suggestions and the picker are help; the page does not wait for them.
      setRows([]);
    }
  }, [api, projectKey]);
  useLive(rev, loadRows, String(projectKey));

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
  const canEdit = (own || maintains) && !trashed;
  const global = m?.kind === "personal" && m.project === null;

  const loadLog = useCallback(async () => {
    if (!data || !(own || maintains)) return;
    try {
      setLog(await api.log(id, logPage, logSize));
      setLogErr("");
    } catch (e) {
      setLog(null);
      setLogErr(codeOf(e) === "not-a-maintainer" ? "The log of a project memory is for the project's maintainers." : refusalOf(e));
    }
  }, [api, id, logPage, logSize, data, own, maintains]);
  useLive(rev, loadLog, `${id}|${logPage}|${logSize}|${own || maintains}`);

  const targets = useMemo(() => targetsOf([...rows.map((r) => ({ id: r.id, name: r.name })), ...(data?.links ?? []).map((l) => ({ id: l.memoryId, name: l.name })), ...(m ? [{ id: m.id, name: m.name }] : [])]), [rows, data, m]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of rows) for (const t of r.tags) c.set(t, (c.get(t) ?? 0) + 1);
    return c;
  }, [rows]);
  // Leaving the page for another memory shows that memory's marks, if the list set any for it.
  useEffect(() => setMarks(marksOf(id)), [id]);

  const act = async (what: () => Promise<unknown>, said?: Parameters<typeof raiseSaid>[0]) => {
    setBusy(true);
    setFail("");
    try {
      await what();
      if (said) raiseSaid(said);
      await reload();
      return true;
    } catch (e) {
      setFail(codeOf(e) === "version-mismatch" ? "An agent or another tab changed this memory after you opened it. It is shown again below; make your change to this version." : refusalOf(e));
      await reload();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const startEdit = () => {
    if (!m) return;
    setForm({ name: m.name, description: m.description, type: m.type, body: toNames(m.body, targets), tags: [...m.tags], err: {} });
    setTimeout(() => firstField.current?.focus(), 0);
  };
  const save = async () => {
    if (!m || !form) return;
    const bad = checkEdit(form);
    if (bad.name || bad.description || bad.body) return setForm({ ...form, err: bad });
    await act(async () => {
      const r = await api.edit(m.id, { version: m.version, name: form.name, description: form.description, type: form.type, body: toIds(form.body, targets), tags: form.tags });
      setForm(null);
      raiseSaid(r.changed ? { id: "memory-saved", title: "Saved", text: m.kind === "project" ? "Saved as a new version. Members see it now." : "Saved as a new version. The old one is in History." } : { id: "memory-saved", title: "No change", text: "Nothing was different, so no version was made." });
    });
  };
  /** Resources and tags change as a whole list, each a new version of the memory. */
  const saveParts = async (parts: { resources?: { id?: string; name: string; description: string; content: string }[]; tags?: string[] }, said: { title: string; text: string }) => {
    if (!m) return;
    const ok = await act(async () => {
      await api.edit(m.id, { version: m.version, ...(parts.resources ? { resources: parts.resources.map(({ id: rid, ...r }) => (rid ? { id: rid, ...r } : r)) } : {}), ...(parts.tags ? { tags: parts.tags } : {}) });
    }, { id: "memory-part", ...said });
    if (!ok) throw new Error("not saved");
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
  const done = (said: { title: string; text: string }) => {
    setDialog(null);
    raiseSaid({ id: "memory-said", ...said });
    void reload();
  };
  const mine = data.votes.mine;
  const where = m.project?.name ?? "Global";
  const who = (e: MemoryLogEntry): string => (e.agentName ? `${e.agentName}, an agent` : e.personId !== null && e.personId === me ? "You, in the console" : "A person");
  const closeDialog = () => (setDialog(null), dialogOpener.current?.focus());
  const opener = (d: NonNullable<typeof dialog>) => (e: { currentTarget: HTMLElement }) => ((dialogOpener.current = e.currentTarget), setDialog(d));
  const editing = form !== null;
  const myFlag = data.canClearMyFlag === true;
  const mayClear = data.canClearFlags === true;
  const asRow: MemoryListRow = { id: m.id, kind: m.kind, projectId: m.project?.id ?? null, type: m.type, state: m.state, name: m.name, description: m.description, tags: m.tags, pinned: m.pinned, updatedAt: m.updatedAt, lastUsed: m.lastUsed, checkedAt: m.checkedAt, weight: m.weight, writtenByName: m.writtenByName, mine: true, version: m.version };

  const voteUp = () =>
    void act(
      async () => {
        if (mine?.reason === "up") await api.withdrawVote(m.id);
        else await api.vote(m.id, "up");
      },
      mine?.reason === "up" ? { id: VOTE_CARD, title: "Vote taken back", text: "What is left of your vote is taken back." } : { id: VOTE_CARD, title: "Promoted", text: `${m.name} moves up in searches.` },
    );
  const voteDown = (e: { currentTarget: HTMLElement }) => {
    if (mine && mine.reason !== "up") return void act(() => api.withdrawVote(m.id), { id: VOTE_CARD, title: "Vote taken back", text: "What is left of your vote is taken back." });
    opener("down")(e);
  };
  const pin = () =>
    void act(
      async () => {
        await api.pin(m.id, !m.pinned);
      },
      {
        id: "memory-pin",
        title: m.pinned ? "Unpinned" : "Pinned",
        text: m.pinned ? `${m.name} no longer leads your lists, and is no longer written to folders that sync pinned only.` : `${m.name} leads your lists, and is written to folders that sync pinned only.`,
        act: { label: m.pinned ? "Pin again" : "Unpin", run: () => void act(async () => void (await api.pin(m.id, m.pinned))) },
      },
    );
  const startDelete = (e: { currentTarget: HTMLElement }) => {
    if (held) return void setFail(heldWords);
    opener("delete")(e);
  };
  const deleteNow = () =>
    void act(async () => {
      const gone = await api.remove(m.id, m.version);
      setDialog(null);
      raiseDeleted(m, gone.endsAt ?? null, () => void api.restore(m.id).then(() => raiseRestored(m, where), (e: unknown) => raiseSaid({ id: "memory-undo", title: "Not restored", text: refusalOf(e) })));
      if (m.kind === "project") window.location.hash = back;
      else onGone();
    });
  const restoreVersion = () =>
    void act(async () => {
      if (!restoring) return;
      const v = (await api.version(m.id, restoring.id)).version;
      await api.edit(m.id, { version: m.version, name: v.name, description: v.description, body: v.body, tags: v.tags, ...(v.type ? { type: v.type } : {}), ...(v.resources ? { resources: v.resources } : {}) });
      setRestoring(null);
      raiseSaid({ id: "memory-restore-version", title: "Version restored", text: "It is the current version now." });
    });
  const memberPage = !own && !maintains && !trashed;
  const global24 = global && own && !trashed;

  return (
    <>
      <div className="mm-backrow">
        <a className="back" href={back}>
          <IconBack /> {trashed ? "All recently deleted" : `All memories in ${where}`}
        </a>
      </div>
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
      <div className="page-h">
        <div>
          <h1 className="mono">
            <Marked text={m.name} words={marks} />
          </h1>
          <p className="lead">
            <Marked text={m.description} words={marks} />
          </p>
        </div>
      </div>
      <div className="row2 mm-badges">
        {trashed && (
          <span className="badge bad">
            <IconCritical />
            Deleted
          </span>
        )}
        <ListScopeBadge kind={m.kind} global={global === true} />
        {!trashed && m.state === "flagged" && !hidden && <span className="badge off">Active</span>}
        {!trashed && <StateBadge state={m.state} flaggers={flaggers > 0 ? flaggers : undefined} hidden={hidden} flaggedBy={data.flaggedBy} conflict={conflict !== null} />}
        <span className="chip">{m.type}</span>
        {m.kind === "project" && <span className="chip">Version {versionNumber}</span>}
        {m.pinned && (
          <span className="badge">
            <IconPin /> Pinned
          </span>
        )}
      </div>
      {trashed && m.endsAt !== undefined && (
        <div className="mm-delbar" role="region" aria-labelledby="del-h">
          <div className="mm-delh">
            <h2 id="del-h">
              <IconCritical />
              Deleted. Gone for good on {dayOf(m.endsAt)}, in {daysLeft(m.endsAt, now)}.
            </h2>
            <div className="row2">
              <Tip bare text={restoreTip(where, m.trashedByKind, true)}>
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
      {shared && ps && <NoMaintainerBar state={ps} />}
      {!trashed && (merged === m.version || conflict || (m.state === "flagged" && (own || maintains)) || (maintains && hidden) || (marks.length > 0 && !editing)) && (
        <Panel>
          {m.kind === "personal" && merged !== null && merged === m.version && (
            <div className="warnbar" role="status" data-testid="merge-notice">
              <span className="tx">
                <b>Merged automatically.</b> Two machines changed different lines, and both changes were kept. Read the text, because it can still disagree with itself.
              </span>
              {data.versions[1] && (
                <button type="button" className="btn sm" onClick={() => setShownVersion({ id: data.versions[1]!.id, mode: "diff" })}>
                  Compare both sides
                </button>
              )}
              <button type="button" className="btn sm" disabled={busy} onClick={() => void act(async () => { await sync.mergeSeen(m.id); setMerged(null); }, { id: "memory-merge", title: "Merge notice cleared", text: "The merged version stays in History." })}>
                Looks right
              </button>
            </div>
          )}
          {conflict && (
            <div className="warnbar" role="status" data-testid="conflict-bar">
              <span className="tx">
                <b>A sync found a conflict.</b> The file on {conflict.machine} and this memory both changed. Agents get the version here until you choose.
              </span>
              <a className="btn sm" href={hashOf({ view: "conflicts", id: conflict.id })}>
                Resolve the conflict
              </a>
            </div>
          )}
          {m.state === "flagged" && (own || maintains) && !hidden && (
            <div className="warnbar" role="status" data-testid="flagged-bar">
              <span className="tx">
                <b>Flagged.</b> Someone reported it as unsafe or wrong. Agents still get it, marked as flagged, until an Admin confirms the flag or {data.flagsToHide} people flag it.
              </span>
            </div>
          )}
          {maintains && hidden && (
            <div className="warnbar" role="status" data-testid="hidden-bar">
              <span className="tx">
                <b>Hidden from members and agents.</b> {plural(flaggers, "different person", "different people")} flagged it. Maintainers were told each time. It stays hidden until you clear the flags. Clearing them does not change the memory.
              </span>
            </div>
          )}
          {marks.length > 0 && !editing && (
            <div className="warnbar mm-hlbar">
              <span className="tx">
                Showing your search, {marks.map((w, i) => <span key={w}>{i > 0 && " and "}“<mark className="mm-hit">{w}</mark>”</span>)}, marked in the text.
              </span>
              <button type="button" className="btn sm" onClick={() => (clearMarks(), setMarks([]))}>
                Clear the marks
              </button>
            </div>
          )}
        </Panel>
      )}
      {fail && (
        <div className="errbox" role="alert">
          {fail}
        </div>
      )}
      {!trashed && (
        <div className="row2 mm-actrow" role="group" aria-label="Actions on this memory">
          {own && (
            <>
              {mayClear && (
                <button type="button" className={hidden ? "btn pri" : "btn"} disabled={busy} aria-haspopup="dialog" onClick={opener("clear")}>
                  Clear flags
                </button>
              )}
              <button type="button" className={editing ? "btn" : "btn pri"} onClick={startEdit} disabled={busy || editing}>
                Edit
              </button>
              {!global && (
                <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" data-testid="memory-share" onClick={opener("share")}>
                  Share…
                </button>
              )}
              {global && requests && projects.length > 0 && (
                <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" data-testid="memory-submit" onClick={opener("submit")}>
                  Submit to a project…
                </button>
              )}
              <button type="button" className="btn" disabled={busy} aria-describedby="d-checked" onClick={() => void act(async () => void (await api.checked(m.id)), { id: "memory-checked", title: "Marked as checked", text: `${m.name} is confirmed as still true today.` })}>
                Mark as checked
              </button>
              <button type="button" className="btn" disabled={busy} aria-pressed={m.pinned} aria-describedby="d-pinned" onClick={pin}>
                {m.pinned ? "Unpin" : "Pin"}
              </button>
              <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={opener("move")}>
                Change project…
              </button>
              {/* Off while pinned (#1515): aria-disabled, so it stays in the tab order and its reason, in words beside it, is read with it; `disabled` only while a change is on its way. */}
              <button type="button" className="btn bad" disabled={busy && !held} aria-haspopup="dialog" aria-disabled={held ? true : undefined} aria-describedby={held ? "mm-del-why" : undefined} data-testid="memory-delete" onClick={startDelete}>
                Delete…
              </button>
              {held && (
                <span className="hint" id="mm-del-why" data-testid="memory-delete-why">
                  {heldWords}
                </span>
              )}
              {global24 && (
                <span className="tip mm-tipw" data-testid="memory-offer-global">
                  <Tip bare text="A Global memory cannot be offered to a member, because it is about you.">
                    {(tip) => (
                      <button type="button" className="mm-info" aria-label="About a Global memory" aria-describedby={tip}>
                        <IconInfo />
                      </button>
                    )}
                  </Tip>
                </span>
              )}
            </>
          )}
          {maintains && (
            <>
              {mayClear && (
                <button type="button" className={hidden ? "btn pri" : "btn"} disabled={busy} aria-haspopup="dialog" onClick={opener("clear")}>
                  Clear flags
                </button>
              )}
              <button type="button" className="btn" onClick={startEdit} disabled={busy || editing}>
                Edit
              </button>
              <button type="button" className="btn bad" disabled={busy} aria-haspopup="dialog" aria-disabled={held ? true : undefined} title={held ? heldWords : undefined} data-testid="memory-delete" onClick={startDelete}>
                Remove…
              </button>
            </>
          )}
          {memberPage && (
            <>
              <button type="button" className="btn pri" disabled={busy} data-testid="memory-copy" onClick={() => void act(async () => { const c = await api.copy(m.id); raiseSaid({ id: "memory-copy", title: "Copied to your memories", text: `Your own personal copy of ${m.name} is in ${where}. ${m.writtenByName}'s later changes do not reach it.`, href: { label: "Open it", href: hashOf({ view: "memory", id: c.id }) } }); })}>
                Copy to my memories
              </button>
              {shared && !requests && <span className="hint">A project memory. A change to it is a request to its maintainers.</span>}
              {shared && requests && m.project && (
                <SuggestChange
                  requests={requests}
                  memories={api}
                  projectId={m.project.id}
                  projectName={m.project.name}
                  memory={memoryForRequest}
                  versionNumber={versionNumber}
                  latest={currentVersion ? { by: currentVersion.authorName, ago: agoOf(currentVersion.t, now) } : undefined}
                  decides={decides}
                  onSent={(said) => done(sayWords(said))}
                />
              )}
              {myFlag ? (
                <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={opener("clear-mine")}>
                  Clear my flag…
                </button>
              ) : (
                requests && (
                  <button type="button" className="btn bad" disabled={busy} aria-haspopup="dialog" onClick={opener("flag")}>
                    <IconWarn /> Flag…
                  </button>
                )
              )}
              {shared && requests && ps && <AskToMaintain api={requests} state={ps} onChanged={projectState.set} onSaid={(t) => raiseSaid({ id: "memory-ask", ...sayWords(t) })} />}
            </>
          )}
          {(own || maintains) && myFlag && (
            <button type="button" className="btn" disabled={busy} aria-haspopup="dialog" onClick={opener("clear-mine")}>
              Clear my flag…
            </button>
          )}
          <span className="mm-spacer" />
          <button type="button" className="btn mm-vote" aria-pressed={mine?.reason === "up"} disabled={busy} onClick={voteUp}>
            <IconUp />
            Vote up
          </button>
          <button type="button" className="btn mm-vote" aria-pressed={mine !== null && mine.reason !== "up"} aria-haspopup="dialog" disabled={busy} onClick={voteDown}>
            <IconDown />
            Vote down…
          </button>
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
          <Section id="sec-text" title="Text" help={trashed ? "What your agents were told, before it was deleted." : "What your agents are told when they open this memory."}>
            <Panel>
              {form ? (
                <>
                  <EditForm
                    f={form}
                    set={setForm}
                    types={global ? ["user", "feedback"] : TYPES}
                    counts={counts}
                    fields={{ focus: firstField }}
                    onSubmit={() => void save()}
                    hint={m.kind === "project" ? "Members see your change as soon as you save." : "Saving makes a new version. The old one stays in History."}
                  />
                  <div className="mm-acts">
                    <button type="button" className="btn pri" disabled={busy} onClick={() => void save()}>
                      Save changes
                    </button>
                    <button type="button" className="btn" onClick={() => setForm(null)}>
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="mm-pad mm-body" id="mm-text" data-testid="memory-body">
                    <Md text={m.body} targets={targets} words={marks} />
                  </div>
                  <div className="mm-acts mm-meta">
                    <Count len={m.body.length} max={LIMIT.body} />
                    <span className="hint">Changed {dayOf(m.updatedAt)}</span>
                  </div>
                </>
              )}
            </Panel>
          </Section>

          {m.source && <SourcePanel m={m} me={me} />}

          <ResourcesSection resources={m.resources} canEdit={canEdit && !editing} targets={targets} save={(next, said) => saveParts({ resources: next }, said)} />

          <HistorySection versions={data.versions} onOpen={(v, mode) => setShownVersion({ id: v.id, mode })} />

          {(own || maintains) && <LogSection log={log} err={logErr} words={ACT_WORDS} whole={WHOLE} name={m.name} who={who} now={now} onPage={setLogPage} onSize={(s) => (setLogSize(s), setLogPage(1))} />}
        </div>

        <div className="mm-stack mm-aside">
          <Section id="sec-tags" title="Tags" help={editing ? "Change them in the form while you edit." : trashed ? undefined : own ? "How search finds this memory. Click a tag to list the memories that have it." : undefined}>
            <Panel>
              <div className="mm-pad">
                <TagField
                  ctx={`mem:${m.id}`}
                  tags={m.tags}
                  label="this memory"
                  canEdit={canEdit && !editing}
                  counts={counts}
                  hit={(t) => marks.includes(t)}
                  onFilter={(t) => {
                    window.location.hash = hashOf(m.project ? { view: "project", id: m.project.id, preset: { tag: t } } : { view: "global", preset: { tag: t } });
                  }}
                  onSave={(tags) => saveParts({ tags }, { title: "Tags changed", text: `${tags.length ? tags.join(", ") : "No tags"} on ${m.name}. That is a new version of the memory.` })}
                />
              </div>
            </Panel>
          </Section>

          <Section id="sec-details" title="Details">
            <Panel>
              <dl className="kv mm-pad">
                <Row k="Project">{where}</Row>
                <Row k="Type">{m.type}</Row>
                <Row k="Who reads it">{global ? "You and your agents, in every project" : m.kind === "project" ? `Every member of ${where} and their agents` : m.mine === false ? "The members of the conversation it came from" : "You and your agents"}</Row>
                <Row k="Written by">{own ? `Your agent ${m.writtenByName}` : m.writtenByName}</Row>
                {m.kind === "project" && <Row k="Added by">{m.writtenByName}, {dayOf(m.createdAt)}</Row>}
                {m.kind === "project" && <Row k="Members see">The current version</Row>}
                <Row k="Changed">
                  <time dateTime={new Date(m.updatedAt).toISOString()}>{dayOf(m.updatedAt)}</time>
                </Row>
                <Row k="Weight">
                  <Weight w={m.weight} />
                  <span className="hint mm-dd">Higher comes first in searches. Votes and use raise it.</span>
                </Row>
                <Row k="Votes">{votesWords(data.votes)}</Row>
                <Row k="Last checked">
                  {m.checkedAt === null ? "Never" : `${agoOf(m.checkedAt, now)}, by ${m.checkedByName ?? "someone"}`}
                  {own && (
                    <span className="hint mm-dd" id="d-checked">
                      Mark as checked when you confirm it is still true.
                    </span>
                  )}
                </Row>
                <Row k="Last used">{agoOf(m.lastUsed, now)}</Row>
                <Row k="Pinned">
                  {m.pinned ? "Yes" : "No"}
                  {own && (
                    <span className="hint mm-dd" id="d-pinned">
                      A pinned memory leads your lists, and is also written to folders that sync pinned only.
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
                <Row k="ID">
                  <span className="mm-id">{m.id}</span>
                </Row>
              </dl>
            </Panel>
          </Section>

          <LinkedSection
            links={data.links}
            canEdit={canEdit && !editing}
            candidates={rows.filter((r) => r.id !== m.id && r.state !== "trashed").map((r) => ({ id: r.id, name: r.name, sub: r.type }))}
            add={async (to, kind) => {
              const ok = await act(async () => void (await api.addLink(m.id, to, kind)), { id: "memory-link", title: "Link added", text: `${m.name} ${kind === "supersedes" ? "replaces" : "is related to"} ${targets.byId.get(to) ?? "that memory"}.` });
              if (!ok) throw new Error("not linked");
            }}
            remove={async (l) => {
              const ok = await act(async () => void (await api.removeLink(m.id, l.memoryId)), { id: "memory-link", title: "Link removed", text: `The link to ${l.name} is gone.` });
              if (!ok) throw new Error("not removed");
            }}
          />
        </div>
      </div>

      {dialog === "delete" && <DeleteMemoryDialog name={m.name} project={m.kind === "project"} now={now} busy={busy} onDelete={deleteNow} onClose={closeDialog} />}
      {dialog === "move" && (
        <MoveDialog
          name={m.name}
          project={where}
          type={m.type}
          projects={projects}
          busy={busy}
          onMove={(to) => void act(async () => { await api.move(m.id, to); setDialog(null); }, { id: "memory-move", title: "Moved", text: `${m.name} is in ${to === null ? "Global" : (projects.find((p) => p.id === to)?.name ?? "that project")} now.` })}
          onClose={closeDialog}
        />
      )}
      {dialog === "share" && (
        <ShareDialog
          requests={requests}
          offers={offers}
          rows={[asRow]}
          project={m.project}
          global={false}
          title={`Share ${m.name}`}
          onClose={closeDialog}
          onDone={(said) => {
            setDialog(null);
            raiseSaid({ id: "memory-said", ...said, ...(said.title.startsWith("Offered") ? { href: { label: "See sent offers", href: hashOf({ view: "inbox", sent: true }) } } : {}) });
            void reload();
          }}
        />
      )}
      {dialog === "submit" && requests && (
        <SubmitToProject requests={requests} memory={{ id: m.id, name: m.name, body: m.body, version: m.version, project: m.project }} projects={projects.map((p) => ({ id: p.id, name: p.name }))} onClose={closeDialog} onSent={(said) => done(sayWords(said))} />
      )}
      {dialog === "down" && (
        <VoteDownDialog
          api={api}
          row={m}
          onClose={closeDialog}
          onDone={(said) => {
            setDialog(null);
            raiseSaid({ id: VOTE_CARD, ...said });
            void reload();
          }}
        />
      )}
      {dialog === "flag" && requests && <FlagDialog memories={api} memory={{ id: m.id, name: m.name }} told={told} limit={ps?.limits.flagsToHide} onClose={closeDialog} onDone={(words) => done(sayWords(words))} />}
      {dialog === "clear" && <ClearFlagDialog memories={api} memory={{ id: m.id, name: m.name }} all onClose={closeDialog} onDone={done} />}
      {dialog === "clear-mine" && <ClearFlagDialog memories={api} memory={{ id: m.id, name: m.name }} all={false} onClose={closeDialog} onDone={done} />}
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
      {shownVersion && (
        <VersionDialog
          api={api}
          memory={m}
          versions={data.versions}
          versionId={shownVersion.id}
          mode={shownVersion.mode}
          canRestore={canEdit}
          targets={targets}
          words={marks}
          onRestore={(v) => (setShownVersion(null), setRestoring(v))}
          onClose={() => setShownVersion(null)}
        />
      )}
      {restoring && <RestoreVersionDialog when={whenOf(restoring.t)} shared={m.kind === "project"} busy={busy} onYes={restoreVersion} onClose={() => setRestoring(null)} />}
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
