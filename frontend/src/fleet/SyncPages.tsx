// The sync of the brain with memory files, in My memories (#1411, SPEC 13.5 and 13.8, mockup/podium-my-memories.html "Import", "Paused syncs" and "Conflicts"): the first sync of a folder as a dry run that nothing leaves until the
// person approves it, a sync that stopped before a mass change, and a memory that changed in two places at once. It is the person's own data and the routes refuse anyone else, an Admin included. A file's name, its
// scan result (a pattern's name, never the matched text) and what it would become are shown; the text of the files is drawn as text.
import { useCallback, useEffect, useRef, useState } from "react";
import { Pager } from "./admin/Pager";
import { PageHeader, Panel, Section } from "./admin/Page";
import { Blank } from "./components/Blank";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { daysLeft, hashOf, plural, refusalOf, useLive } from "./memoriesView";
import { whenOf } from "./recordLines";
import type { ImportItem, ImportUpload, SyncApi, SyncConflictDetail, SyncConflictRow, SyncFolder, SyncRecord } from "./respondApi";

/** The harness's own name for the person. */
const harnessName = (h: string): string => (h === "claude-code" ? "Claude Code" : h === "opencode" ? "OpenCode" : h);
const folderWords = (u: { harness: string; machine: string }): string => `the ${harnessName(u.harness)} memory folder on ${u.machine}`;

/** What waits on the person in this area, for the menu's counts: the first syncs, the paused ones and the conflicts. */
export function useSyncCounts(api: SyncApi, rev: number, on: boolean): { imports: number; paused: number; conflicts: number } {
  const [n, setN] = useState({ imports: 0, paused: 0, conflicts: 0 });
  const load = useCallback(async () => {
    if (!on) return;
    try {
      const [i, c] = await Promise.all([api.imports(), api.conflicts()]);
      setN({ imports: i.uploads.filter((u) => u.kind === "import").length, paused: i.uploads.filter((u) => u.kind === "pause").length, conflicts: c.conflicts.length });
    } catch {
      // A count that cannot be read is not shown as zero: the page says why when it is opened.
    }
  }, [api, on]);
  useLive(rev, load, String(on));
  return n;
}

/** The dialogs of this area ask first and put the focus on their safe button. */
function Ask(props: { id: string; title: string; text: string; yes: string; danger?: boolean; busy: boolean; err: string; onYes: () => void; onNo: () => void }) {
  const no = useRef<HTMLButtonElement>(null);
  return (
    <Modal titleId={`${props.id}-h`} title={props.title} onClose={props.onNo} className="sm sg-adm" role="alertdialog" describedBy={`${props.id}-d`} initialFocus={no}>
      <div className="sbody">
        <div className="callout mm-ask" id={`${props.id}-d`}>
          <IconWarn className="wicon" />
          <p>{props.text}</p>
        </div>
        {props.err && (
          <div className="err" role="alert">
            {props.err}
          </div>
        )}
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button ref={no} type="button" className="btn" onClick={props.onNo}>
          Cancel
        </button>
        <button type="button" className={props.danger ? "btn bad" : "btn pri"} disabled={props.busy} onClick={props.onYes}>
          {props.yes}
        </button>
      </div>
    </Modal>
  );
}

/** The lists as the server holds them, read again when the stream's counter moves. */
function useImports(api: SyncApi, rev: number): { uploads: ImportUpload[] | null; err: string; reload: () => Promise<void> } {
  const [uploads, setUploads] = useState<ImportUpload[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try {
      setUploads((await api.imports()).uploads);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api]);
  const reload = useLive(rev, load, "imports");
  return { uploads, err, reload };
}

const bytesOf = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);
const sizeOf = (bytes: number): string => (bytes < 1024 ? `${bytes} ${bytes === 1 ? "character" : "characters"}` : `${(bytes / 1024).toFixed(1)} KB`);

/** A first sync: each file with its scan, approved one by one or all at once. Nothing has happened on either side until the person approves, and the machine carries it out at its next sync. */
export function ImportPage({ api, rev, now }: { api: SyncApi; rev: number; now: number }) {
  const { uploads, err, reload } = useImports(api, rev);
  const lists = (uploads ?? []).filter((u) => u.kind === "import");
  // The folder each list is of, for the choice of what to write to it and the size of its index (SPEC 13.5).
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  // What an approval or a thrown-away list said is the page's, not its card's: the list leaves the page when it is carried out, and the person still reads what happened.
  const [said, setSaid] = useState("");
  const loadFolders = useCallback(async () => {
    try {
      setFolders((await api.folders()).folders);
    } catch {
      // The list is shown without the choice; the Folders tab says why it could not be read.
      setFolders([]);
    }
  }, [api]);
  const reloadFolders = useLive(rev, loadFolders, "folders");
  return (
    <>
      <PageHeader title="Import" lead="A folder's first sync. Nothing has happened yet: check the files, then approve what may go up." />
      {said && (
        <p className="hint" role="status" data-testid="import-said">
          {said}
        </p>
      )}
      {err && !uploads ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !uploads ? (
        <p className="hint">Loading…</p>
      ) : lists.length === 0 ? (
        <Blank title="Nothing to import">When you turn Sync on for a machine in My reporters, the first sync of each of its memory folders shows here before anything changes.</Blank>
      ) : (
        lists.map((u) => <ImportCard key={u.id} u={u} api={api} now={now} reload={reload} folder={folders.find((f) => f.reporterKey === u.reporterKey && f.harness === u.harness && f.folderId === u.folderId)} reloadFolder={reloadFolders} onSaid={setSaid} />)
      )}
    </>
  );
}

function ImportCard({ u, api, now, reload, folder, reloadFolder, onSaid }: { u: ImportUpload; api: SyncApi; now: number; reload: () => Promise<void>; folder: SyncFolder | undefined; reloadFolder: () => Promise<void>; onSaid: (words: string) => void }) {
  const [picked, setPicked] = useState<Set<number>>(() => new Set(u.items.filter((i) => !i.approved && i.scan === null).map((i) => i.pos)));
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [asking, setAsking] = useState<"approve" | "discard" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const ok = u.items.filter((i) => i.scan === null);
  const blocked = u.items.filter((i) => i.scan !== null);
  const waiting = ok.filter((i) => !i.approved);
  const chosen = waiting.filter((i) => picked.has(i.pos));
  const shown = u.items.slice((page - 1) * pageSize, page * pageSize);
  const toggle = (i: ImportItem) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(i.pos)) n.delete(i.pos);
      else n.add(i.pos);
      return n;
    });
  const run = async <T,>(work: () => Promise<T>, said: string | ((out: T) => string)) => {
    setBusy(true);
    setErr("");
    try {
      const out = await work();
      setAsking(null);
      onSaid(typeof said === "string" ? said : said(out));
      await reload();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const id = `imp-${u.id.slice(0, 8)}`;
  return (
    <article className="panel mm-card" aria-labelledby={`${id}-h`} data-testid="import-card">
      <div className="dhead">
        <div>
          <h2 id={`${id}-h`}>From {folderWords(u)}</h2>
          <p className="hint">
            Found {whenOf(u.createdAt)}. If nobody approves it, the list is thrown away in {daysLeft(u.endsAt, now)} and the next sync asks again. Your files stay where they are.
          </p>
        </div>
      </div>
      <div className="mm-stats" role="group" aria-label="What this sync will do">
        <span className="mm-stat">
          <span className="mm-tv">{waiting.length}</span>
          <span className="mm-tl">{waiting.length === 1 ? "file waits to go up to the brain" : "files wait to go up to the brain"}</span>
        </span>
        <span className="mm-stat">
          <span className="mm-tv">{ok.length - waiting.length}</span>
          <span className="mm-tl">approved, done at the next sync</span>
        </span>
        <span className={blocked.length ? "mm-stat mm-stat-bad" : "mm-stat"}>
          <span className="mm-tv">{blocked.length}</span>
          <span className="mm-tl">{blocked.length === 1 ? "file stays: it holds a secret" : "files stay: they hold a secret"}</span>
        </span>
      </div>
      {folder && (
        <div className="mm-impmeta" data-testid="write-choice">
          <span className="mm-impwhat">
            <span className="mm-flabel" id={`${id}-w`}>
              Write to the folder
            </span>
            <span className="seg mm-segw" role="group" aria-labelledby={`${id}-w`}>
              {([false, true] as const).map((pinned) => (
                <button
                  key={String(pinned)}
                  type="button"
                  aria-pressed={folder.pinnedOnly === pinned}
                  onClick={() =>
                    folder.pinnedOnly !== pinned &&
                    void api
                      .setFolder({ reporterKey: u.reporterKey, harness: u.harness, folderId: u.folderId }, { pinnedOnly: pinned })
                      .then(reloadFolder)
                      .catch((e) => setErr(refusalOf(e)))
                  }
                >
                  {pinned ? `Pinned only (${folder.index.pinned.files})` : "Everything"}
                </button>
              ))}
            </span>
          </span>
          <span className="hint" title="The harness may load this folder's index into every session. Pinned only keeps it smaller.">
            Index about {bytesOf(folder.pinnedOnly ? folder.index.pinned.bytes : folder.index.all.bytes)}
          </span>
        </div>
      )}
      <p className="mm-what mm-pad">
        Each file becomes a memory of yours that your agents on every machine can find. A file that holds a secret is never uploaded, and its text is not shown.{" "}
        {u.memoryMode ? `Approving makes the memories at once. Nothing is written to ${u.machine}, and its files stay where they are.` : `Nothing is written to ${u.machine} by approving, and nothing leaves it until its next sync.`}
      </p>
      {err && asking === null && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      <div className="tw2">
        <table className="ptab mm-list mm-imp mm-cards" aria-label={`Files from ${folderWords(u)}`}>
          <thead>
            <tr>
              <th scope="col" className="chk">
                <span className="vh">Approve</span>
              </th>
              <th scope="col">File</th>
              <th scope="col">Type</th>
              <th scope="col">Size</th>
              <th scope="col">Secret scan</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => (
              <tr key={i.pos} className={i.scan !== null ? "mm-blocked" : undefined}>
                <td className="chk">
                  <input type="checkbox" checked={i.approved || picked.has(i.pos)} disabled={i.approved || i.scan !== null} onChange={() => toggle(i)} aria-label={`Upload ${i.name}`} />
                </td>
                <td className="name">
                  <div className="mm-cell">
                    <span className="mono">{i.name}</span>
                    {i.scan === null && <span className="mm-desc">{i.description || i.title}</span>}
                  </div>
                </td>
                <td className="mm-c" data-l="Type">
                  {i.type}
                </td>
                <td className="mm-c" data-l="Size">
                  {sizeOf(i.bytes)}
                </td>
                <td className="mm-c" data-l="Secret scan">
                  {i.scan !== null ? <span className="badge bad">Stays on {u.machine}: holds a “{i.scan}”</span> : i.approved ? <span className="badge ok">Approved</span> : <span className="badge ok">No secret found</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager id={id} page={page} pageSize={pageSize} total={u.items.length} onPage={setPage} onSize={(n) => (setPageSize(n), setPage(1))} />
      <div className="mm-acts">
        <button type="button" className="btn sm" onClick={() => setPicked(new Set(waiting.map((i) => i.pos)))}>
          Select all
        </button>
        <button type="button" className="btn sm" onClick={() => setPicked(new Set())}>
          Select none
        </button>
        <span className="hint" role="status">
          {chosen.length} selected to upload.
        </span>
        <span className="grow" />
        <button type="button" className="btn" onClick={() => setAsking("discard")}>
          Throw this list away…
        </button>
        <button type="button" className="btn pri" disabled={chosen.length === 0} aria-haspopup="dialog" onClick={() => setAsking("approve")}>
          Approve {chosen.length}…
        </button>
      </div>
      {asking === "approve" && (
        <Ask
          id={`${id}-yes`}
          title={`Approve ${plural(chosen.length, "file", "files")}?`}
          text={
            u.memoryMode
              ? `${chosen.length === 1 ? "It becomes" : "Each becomes"} a memory of yours now. Nothing is changed on ${u.machine}, and the files you leave out stay there and are not uploaded.`
              : `${u.machine} uploads ${chosen.length === 1 ? "it" : "them"} at its next sync, and each becomes a memory of yours. Nothing is changed on the machine, and the files you leave out stay there and are not uploaded.`
          }
          yes="Approve"
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void run(() => api.approve(u.id, chosen.length === waiting.length ? { all: true } : { positions: chosen.map((i) => i.pos) }), (out) => `Approved ${plural(chosen.length, "file", "files")}. ${u.memoryMode ? "They are memories of yours now." : `${u.machine} uploads them at its next sync.`}${out.duplicates ? ` ${plural(out.duplicates, "file was", "files were")} already a memory of yours, so no second copy was made.` : ""}${out.notGlobal ? ` ${plural(out.notGlobal, "file was", "files were")} left out: a Global memory must be of type user or feedback, and this folder has no project.` : ""}`)}
        />
      )}
      {asking === "discard" && (
        <Ask
          id={`${id}-no`}
          title="Throw this list away?"
          text={`Nothing is uploaded and nothing changes on ${u.machine}. Its next sync makes the list again and asks you again.`}
          yes="Throw it away"
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void run(() => api.discard(u.id), "The list was thrown away.")}
        />
      )}
    </article>
  );
}

/** A sync that stopped before a mass change: more would be deleted than a sync may without being asked. Nothing has changed, here or on any machine. */
export function PausedPage({ api, rev }: { api: SyncApi; rev: number }) {
  const { uploads, err, reload } = useImports(api, rev);
  const lists = (uploads ?? []).filter((u) => u.kind === "pause");
  return (
    <>
      <PageHeader
        title="Paused syncs"
        lead="A sync stops and asks you before it deletes more than 3 memories (or 10 in a day), or writes or removes more than 20 files at once. Then a folder that was moved, emptied or replaced cannot wipe out your memories by mistake."
      />
      {err && !uploads ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !uploads ? (
        <p className="hint">Loading…</p>
      ) : lists.length === 0 ? (
        <Blank title="No paused syncs">If a sync would change a lot at once, it stops before doing anything and shows here.</Blank>
      ) : (
        lists.map((u) => <PausedCard key={u.id} u={u} api={api} reload={reload} />)
      )}
    </>
  );
}

function PausedCard({ u, api, reload }: { u: ImportUpload; api: SyncApi; reload: () => Promise<void> }) {
  const [asking, setAsking] = useState<"yes" | "no" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const n = u.items.length;
  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setErr("");
    try {
      await work();
      setAsking(null);
      await reload();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const id = `ps-${u.id.slice(0, 8)}`;
  return (
    <article className="panel mm-card" aria-labelledby={`${id}-h`} data-testid="paused-card">
      <div className="dhead">
        <div>
          <h2 id={`${id}-h`}>
            {u.machine}: {n} memory {n === 1 ? "file is" : "files are"} missing
          </h2>
          <p className="hint">Found at its sync on {whenOf(u.createdAt)}. Nothing has changed yet, here or on any machine.</p>
        </div>
      </div>
      <p className="mm-what mm-pad">
        {plural(n, "memory", "memories")} had {n === 1 ? "a file" : "files"} in {folderWords(u)} at its last sync. {n === 1 ? "The file is" : "The files are"} gone now, so the sync would delete {n === 1 ? "the memory" : "the memories"} everywhere. It stopped to ask you first.
      </p>
      <ul className="mm-rows mm-plist">
        {u.items.slice((page - 1) * pageSize, page * pageSize).map((i) => (
          <li key={i.pos}>
            <div>
              {i.memoryId ? (
                <a className="mm-open mono" href={hashOf({ view: "memory", id: i.memoryId })}>
                  {i.title}
                </a>
              ) : (
                <span className="mono">{i.title}</span>
              )}
              <span className="sub">{i.description}</span>
            </div>
          </li>
        ))}
      </ul>
      <Pager id={id} page={page} pageSize={pageSize} total={n} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
      <div className="mm-decide">
        <p className="mm-q">
          <b>Were the files deleted on purpose?</b>
        </p>
        <div className="row2">
          <button type="button" className="btn bad" aria-haspopup="dialog" onClick={() => setAsking("yes")}>
            Yes, delete the {plural(n, "memory", "memories")}…
          </button>
          <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setAsking("no")}>
            No, keep the {plural(n, "memory", "memories")}…
          </button>
        </div>
      </div>
      {asking === "yes" && (
        <Ask
          id={`${id}-yes`}
          title={`Delete ${plural(n, "memory", "memories")}?`}
          text={`They go to Recently deleted, where you can restore them for 30 days. Your other machines remove their copies at their next sync. ${u.machine} deletes them at its next sync, once you approve.`}
          yes="Delete them"
          danger
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void run(() => api.approve(u.id, { all: true }))}
        />
      )}
      {asking === "no" && (
        <Ask
          id={`${id}-no`}
          title={`Keep ${plural(n, "memory", "memories")}?`}
          text={`Nothing is deleted. ${u.machine} writes the files back at its next sync. Choose this if the folder was moved, cleared or is a fresh checkout.`}
          yes="Keep them"
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void run(() => api.discard(u.id))}
        />
      )}
    </article>
  );
}

const TYPES: SyncRecord["type"][] = ["user", "feedback", "project", "reference"];
const MARKER = /^(<{7}|={7}|>{7})/m;

/** Both sides of one field, with a mark where they differ. */
function Side({ label, rec, other }: { label: string; rec: SyncRecord; other: SyncRecord }) {
  const field = (name: string, a: string, b: string, pre = false) => (
    <div className="f">
      <span className="mm-flabel">
        {name}
        {a !== b && <span className="badge soon mm-differs">differs</span>}
      </span>
      {pre ? <pre className="mm-text">{a || " "}</pre> : <span>{a || " "}</span>}
    </div>
  );
  return (
    <div className="mm-cside">
      <div className="mm-sideh">
        <b>{label}</b>
      </div>
      {field("Title", rec.name, other.name)}
      {field("Description", rec.description, other.description)}
      {field("Type", rec.type, other.type)}
      {field("Tags", rec.tags.join(", ") || "none", other.tags.join(", ") || "none")}
      {field("Text", rec.body, other.body, true)}
    </div>
  );
}

/** The conflicts of a sync: a memory that changed on the machine and on the server at once, in lines that touch. Agents get the server's version until the person settles it, and a settled conflict does not return. */
export function ConflictsPage({ api, rev, selected }: { api: SyncApi; rev: number; selected: string | null }) {
  const [list, setList] = useState<SyncConflictRow[] | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try {
      setList((await api.conflicts()).conflicts);
      setErr("");
    } catch (e) {
      setErr(refusalOf(e));
    }
  }, [api]);
  const reload = useLive(rev, load, "conflicts");
  const open = list ? (list.find((c) => c.id === selected) ?? list[0] ?? null) : null;
  return (
    <>
      <PageHeader title="Conflicts" lead="A memory changed in two places at once, and the changes touch the same lines, so Podium cannot combine them by itself. You choose what it should say." />
      {err && !list ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !list ? (
        <p className="hint">Loading…</p>
      ) : list.length === 0 ? (
        <Blank title="No conflicts">When a sync finds that a file and the server changed the same lines, the conflict shows here.</Blank>
      ) : (
        <>
          {list.length > 1 && (
            <Panel>
              <div className="tw2">
                <table className="ptab mm-list mm-cards" aria-label="Conflicts">
                  <thead>
                    <tr>
                      <th scope="col">Memory</th>
                      <th scope="col">Where</th>
                      <th scope="col">Found</th>
                      <th scope="col">
                        <span className="vh">Open</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((c) => (
                      <tr key={c.id} className={c.id === open?.id ? "mm-cur" : undefined}>
                        <td className="name">
                          {c.name}
                          {c.id === open?.id && <span className="hint"> (open below)</span>}
                        </td>
                        <td className="mm-c" data-l="Where">
                          {c.machine}
                        </td>
                        <td className="mm-c" data-l="Found">
                          {whenOf(c.createdAt)}
                        </td>
                        <td className="n mm-c">
                          {c.id !== open?.id && (
                            <a className="btn sm" href={hashOf({ view: "conflicts", id: c.id })} aria-label={`Resolve ${c.name}`}>
                              Resolve
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}
          {open && <ConflictCard key={open.id} row={open} api={api} onDone={reload} />}
        </>
      )}
    </>
  );
}

function ConflictCard({ row, api, onDone }: { row: SyncConflictRow; api: SyncApi; onDone: () => Promise<void> }) {
  const [d, setD] = useState<SyncConflictDetail | null>(null);
  const [err, setErr] = useState("");
  const [draft, setDraft] = useState<SyncRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  useEffect(() => {
    let live = true;
    api
      .conflict(row.id)
      .then((r) => {
        if (!live) return;
        setD(r);
        setDraft(r.draft);
      })
      .catch((e) => live && setErr(refusalOf(e)));
    return () => {
      live = false;
    };
  }, [api, row.id]);
  const settle = async (choice: "server" | "local" | { content: SyncRecord }, said: string) => {
    setBusy(true);
    setErr("");
    try {
      await api.resolve(row.id, choice);
      setSaved(said);
      await onDone();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (!d || !draft) {
    return err ? (
      <div className="errbox" role="alert">
        {err}
      </div>
    ) : (
      <p className="hint">Loading…</p>
    );
  }
  const marked = MARKER.test(draft.body) || MARKER.test(draft.description) || MARKER.test(draft.name);
  const set = (to: Partial<SyncRecord>) => setDraft({ ...draft, ...to });
  return (
    <div className="mm-steps" data-testid="conflict">
      <section className="panel" aria-labelledby="conf-h">
        <div className="dhead">
          <div>
            <h2 id="conf-h">
              <a className="mm-open" href={hashOf({ view: "memory", id: row.memoryId })}>
                {d.server.name}
              </a>
            </h2>
            <p className="hint">
              {row.machine} synced {whenOf(row.createdAt)}. Its file and the server both changed this memory since the version it was made from. Until you save, agents get the server's version and the file stays as it is.
            </p>
          </div>
        </div>
      </section>
      <Section id="conf-sides" title="1. The two sides" help={d.clean ? "The changes do not touch the same lines, and the merge below combines them." : `Both sides changed ${d.fields.join(" and ")}. Marked parts differ.`}>
        <Panel>
          <div className="mm-sides">
            <Side label={`The file on ${row.machine}`} rec={d.local} other={d.server} />
            <Side label="The server" rec={d.server} other={d.local} />
          </div>
          <div className="mm-acts">
            <button type="button" className="btn sm" disabled={busy} onClick={() => void settle("local", "Saved the file's version.")}>
              Keep the file's
            </button>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void settle("server", "Kept the server's version.")}>
              Keep the server's
            </button>
          </div>
        </Panel>
      </Section>
      <Section id="conf-merge" title="2. Check the result" help={d.clean ? "The merge made by Podium's own rules. Change it if it is not what you mean." : "Where the sides touch the same lines, both are kept between markers. Edit the text so that it says what it should, and remove the markers."}>
        <Panel>
          <div className="mm-pad">
            <div className="f">
              <label htmlFor="cf-name">Title</label>
              <input id="cf-name" className="field" value={draft.name} onChange={(e) => set({ name: e.target.value })} />
            </div>
            <div className="f mm-gap">
              <label htmlFor="cf-desc">Description</label>
              <input id="cf-desc" className="field" value={draft.description} onChange={(e) => set({ description: e.target.value })} />
            </div>
            <div className="f mm-gap">
              <label htmlFor="cf-type">Type</label>
              <select id="cf-type" className="field mm-short" value={draft.type} onChange={(e) => set({ type: e.target.value as SyncRecord["type"] })}>
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="f mm-gap">
              <label htmlFor="cf-body">Text</label>
              <textarea id="cf-body" className="field mm-tall" value={draft.body} onChange={(e) => set({ body: e.target.value })} />
            </div>
          </div>
        </Panel>
      </Section>
      <Section id="conf-save" title="3. Save" help="">
        <Panel>
          <div className="mm-acts mm-savebar">
            <button type="button" className="btn pri" disabled={busy || marked} aria-describedby="c-need" onClick={() => void settle({ content: draft }, "Saved. The memory has a new version made from both sides.")}>
              Save the result
            </button>
            <span className="hint" id="c-need">
              {marked ? "Remove the markers (<<<<<<<, ======= and >>>>>>>) from the text first." : `The result becomes the memory's new version, on the server and, at its next sync, in the file on ${row.machine}.`}
            </span>
          </div>
          {saved && (
            <p className="hint mm-pad" role="status">
              {saved}
            </p>
          )}
          {err && (
            <div className="errbox" role="alert">
              {err}
            </div>
          )}
        </Panel>
      </Section>
    </div>
  );
}
