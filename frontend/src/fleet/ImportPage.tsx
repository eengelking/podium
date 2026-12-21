// Import in My memories (#1411, #1678, SPEC 13.5 and 13.8, mockup/podium-align-my-memories.html sections 22 and 23): a folder's first sync as a dry run. The head says what will happen and holds the one action; section 1
// lists the files that would go up, each with its tags and a Review window, and section 2 the memories the sync would write into the folder. Nothing leaves the console until the person applies it. A file that needs a tag,
// or holds a secret, is not counted. It is the person's own data; a file's name, its scan result (a pattern's name, never the matched text) and its text are drawn as text.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pager, PAGE_SIZES } from "./admin/Pager";
import { PageHeader, Panel, Section } from "./admin/Page";
import { Blank } from "./components/Blank";
import { IconCheck, IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { dropNotice, raiseNotice } from "./components/noticeStore";
import { Tip } from "./components/Tip";
import { TagField } from "./MemoryListParts";
import { Count, LIMIT } from "./MemorySections";
import { Md, type LinkTargets } from "./MemoryText";
import { hashOf, plural, refusalOf, useLive } from "./memoriesView";
import { Ask, harnessName, useImports } from "./SyncPages";
import type { ImportEdit, ImportItem, ImportUpload, SyncApi, SyncFolder, SyncOrigin } from "./respondApi";

const NO_LINKS: LinkTargets = { byId: new Map(), byTitle: new Map() };
const TYPES = ["user", "feedback", "project", "reference"];
/** How long the notice of an applied or thrown-away list stays, as a Conflicts notice does. */
const SAID_MS = 20_000;

/** What the person changed of one item and has not applied yet. */
interface Draft {
  include?: boolean;
  type?: string;
  description?: string;
  body?: string;
  tags?: string[];
  /** The person changed it in Review's Edit view, which the list and the window say. */
  edited?: boolean;
}
type Drafts = Record<number, Draft>;
/** The drafts by list, kept while the console is open, so that opening a memory and coming back loses nothing. */
const kept = new Map<string, Drafts>();

const stem = (name: string): string => name.replace(/\.md$/, "");
const dayOfMonth = (t: number): string => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const bytesOf = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);

/** "Why the brain has it": who wrote the memory the folder lacks, and when. */
function whyOf(o: SyncOrigin | null): string {
  if (!o) return "";
  const on = dayOfMonth(o.at);
  if (o.by === "agent") return `Your agent ${o.name} wrote it on ${on}.`;
  if (o.by === "offer") return `You saved it from an offer by ${o.name} on ${on}.`;
  if (o.by === "copy") return `You copied it from another memory on ${on}.`;
  if (o.by === "review") return `You approved a change to it on ${on}.`;
  return `You wrote it on ${on}.`;
}

/** A file as the person has it now: the list's own values with their drafts over them. */
interface Row {
  item: ImportItem;
  include: boolean;
  type: string;
  description: string;
  body: string;
  tags: string[];
  edited: boolean;
}
const rowOf = (item: ImportItem, d: Draft = {}): Row => ({
  item,
  include: item.scan === null && (d.include ?? true),
  type: d.type ?? item.type,
  description: d.description ?? item.description,
  body: d.body ?? item.body,
  tags: d.tags ?? item.tags,
  edited: d.edited === true,
});
/** Length is the server's to judge: its limits may be above the default ones, and a file left out here is never uploaded, so a change that is too long is refused by name when it is applied. */
const importable = (r: Row): boolean => r.item.scan === null && r.include && r.tags.length > 0;

/** What the draft changes of a file, or nothing. */
function editOf(r: Row): ImportEdit | null {
  const { item } = r;
  const edit: ImportEdit = {
    pos: item.pos,
    ...(r.type !== item.type ? { type: r.type } : {}),
    ...(r.description !== item.description ? { description: r.description } : {}),
    ...(r.body !== item.body ? { body: r.body } : {}),
    ...(r.tags.join(" ") !== item.tags.join(" ") ? { tags: r.tags } : {}),
  };
  return Object.keys(edit).length > 1 ? edit : null;
}

type Outcome = "" | "applied" | "thrown";

/** A first sync: each file with its scan and tags, and the memories to write, applied in one step. Nothing has happened on either side until the person applies it, and the machine carries it out at its next sync. */
export function ImportPage({ api, rev }: { api: SyncApi; rev: number }) {
  const { uploads, err, reload } = useImports(api, rev);
  const lists = (uploads ?? []).filter((u) => u.kind === "import");
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  // What happened here: the list leaves the page when it is carried out, and the person still reads what happened.
  const [last, setLast] = useState<{ what: Outcome; machine: string; memoryMode: boolean }>({ what: "", machine: "", memoryMode: false });
  const loadFolders = useCallback(async () => {
    try {
      setFolders((await api.folders()).folders);
    } catch {
      // The list is shown without the choice; the Folders tab says why it could not be read.
      setFolders([]);
    }
  }, [api]);
  const reloadFolders = useLive(rev, loadFolders, "folders");
  useEffect(() => {
    let live = true;
    // The tags the person has used are the editor's suggestions; without them it still takes a typed tag.
    void api
      .tags()
      .then((r) => live && setCounts(new Map(r.tags.map((t) => [t.tag, t.count]))))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  // A list with something approved was applied: it waits for its machine and asks nothing. One applied or thrown away here is left out at once, before the server's list is read again.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const waiting = lists.filter((u) => !gone.has(u.id) && !u.items.some((i) => i.approved));
  const applied = lists.find((u) => u.items.some((i) => i.approved));
  const done = applied ? { what: "applied" as const, machine: applied.machine, memoryMode: applied.memoryMode } : last;
  return (
    <>
      <PageHeader title="Import" lead="A folder's first sync. Nothing has happened yet: check the files, then apply it." />
      {err && !uploads ? (
        <div className="errbox" role="alert">
          {err}
        </div>
      ) : !uploads ? (
        <p className="hint">Loading…</p>
      ) : waiting.length === 0 ? (
        <Blank title="Nothing to import">
          {done.what === "thrown"
            ? "The list was thrown away. Nothing was uploaded or written. The folder's next first sync makes a new one."
            : done.what === "applied"
              ? done.memoryMode
                ? "The import is applied. The files are memories of yours now."
                : `The import is applied. ${done.machine} uploads and writes the files at its next sync.`
              : "When you turn Sync on for a folder in Settings > Memories, its first sync shows here before anything changes."}
        </Blank>
      ) : (
        waiting.map((u) => (
          <ImportCard
            key={u.id}
            u={u}
            api={api}
            counts={counts}
            reload={reload}
            folder={folders.find((f) => f.reporterKey === u.reporterKey && f.harness === u.harness && f.folderId === u.folderId)}
            reloadFolder={reloadFolders}
            onDone={(what) => {
              setLast({ what, machine: u.machine, memoryMode: u.memoryMode });
              setGone((g) => new Set(g).add(u.id));
            }}
          />
        ))
      )}
    </>
  );
}

/** A heading the head's counts and the tags bar jump to. */
const jump = (id: string) => {
  const h = document.getElementById(id);
  h?.scrollIntoView?.({ block: "start" });
  h?.setAttribute("tabindex", "-1");
  h?.focus({ preventScroll: true });
};

function notice(id: string, title: string, words: string) {
  const key = `import-${id}`;
  raiseNotice(
    {
      id: key,
      severity: "info",
      name: title,
      onClose: () => dropNotice(key),
      body: (
        <>
          <b>{title}.</b> {words}
        </>
      ),
    },
    SAID_MS,
  );
}

function Stat({ value, label, to, bad }: { value: number; label: string; to: string; bad?: boolean }) {
  return (
    <button type="button" className={bad ? "mm-stat mm-stat-bad" : "mm-stat"} onClick={() => jump(to)}>
      <span className="mm-tv">{value}</span> <span className="mm-tl">{label}</span>
    </button>
  );
}

function ScanBadge({ scan, machine }: { scan: string | null; machine: string }) {
  return scan !== null ? (
    <span className="badge bad">
      <IconX />
      Stays on {machine}: holds a “{scan}”
    </span>
  ) : (
    <span className="badge ok">
      <IconCheck />
      No secret found
    </span>
  );
}

function ImportCard({ u, api, counts, reload, folder, reloadFolder, onDone }: { u: ImportUpload; api: SyncApi; counts: ReadonlyMap<string, number>; reload: () => Promise<void>; folder: SyncFolder | undefined; reloadFolder: () => Promise<void>; onDone: (what: Outcome) => void }) {
  const [drafts, setDrafts] = useState<Drafts>(() => kept.get(u.id) ?? {});
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0]!);
  const [asking, setAsking] = useState<"apply" | "discard" | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const opener = useRef<HTMLElement | null>(null);
  const change = (pos: number, patch: Draft) =>
    setDrafts((all) => {
      const next = { ...all, [pos]: { ...all[pos], ...patch } };
      kept.set(u.id, next);
      return next;
    });
  const files = u.items.filter((i) => !i.write).map((i) => rowOf(i, drafts[i.pos]));
  const writes = u.items.filter((i) => i.write).map((i) => rowOf(i, drafts[i.pos]));
  const up = files.filter(importable);
  const down = writes.filter((w) => w.include);
  const need = files.filter((r) => r.item.scan === null && r.include && r.tags.length === 0);
  const blocked = files.filter((r) => r.item.scan !== null);
  const pages = Math.max(1, Math.ceil(files.length / pageSize));
  const shown = files.slice((Math.min(page, pages) - 1) * pageSize, Math.min(page, pages) * pageSize);
  const machine = u.machine;
  const id = `imp-${u.id.slice(0, 8)}`;
  const upId = `${id}-up`;
  const writeId = `${id}-write`;
  const written = plural(down.length, "memory", "memories");
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setErr("");
    try {
      await work();
      setAsking(null);
      kept.delete(u.id);
      await reload();
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const apply = () =>
    run(async () => {
      const edits = up.flatMap((r) => editOf(r) ?? []);
      const out = await api.approve(u.id, { positions: [...up, ...down].map((r) => r.item.pos), ...(edits.length ? { edits } : {}) });
      onDone("applied");
      notice(
        u.id,
        "Import applied",
        u.memoryMode
          ? `${plural(out.made ?? up.length, "file is a memory", "files are memories")} of yours now.${out.duplicates ? ` ${plural(out.duplicates, "file was", "files were")} already a memory of yours, so no second copy was made.` : ""}${out.notGlobal ? ` ${plural(out.notGlobal, "file was", "files were")} left out: a Global memory must be of type user or feedback, and this folder has no project.` : ""}`
          : `${machine} does it at its next sync.`,
      );
    });
  const discard = () =>
    run(async () => {
      await api.discard(u.id);
      onDone("thrown");
      notice(u.id, "List thrown away", "Nothing was uploaded or written.");
    });
  const review = (k: number, el: HTMLElement) => {
    opener.current = el;
    setOpen(k);
  };
  const close = () => {
    setOpen(null);
    opener.current?.focus();
  };
  const tagsOf = (ctx: string, r: Row) => (
    <TagField
      ctx={ctx}
      tags={r.tags}
      label={r.item.name}
      canEdit
      need
      counts={counts}
      onSave={async (tags) => {
        change(r.item.pos, { tags });
        setSaid("Tags changed.");
      }}
    />
  );
  return (
    <div className="mm-steps" data-testid="import-card">
      <Panel className="mm-impcard">
        <div className="mm-imphead">
          <div className="mm-stats" role="group" aria-label="What this sync will do">
            <Stat value={up.length} label={up.length === 1 ? "file goes up to the brain" : "files go up to the brain"} to={upId} />
            <Stat value={down.length} label={down.length === 1 ? `memory is written to ${machine}` : `memories are written to ${machine}`} to={writeId} />
            <Stat value={blocked.length} label={blocked.length === 1 ? "file stays: it holds a secret" : "files stay: they hold a secret"} to={upId} bad />
          </div>
          <div className="mm-impgo">
            <Tip bare className="mm-tipw" text={u.memoryMode ? "The memories are made now. You confirm first." : `${machine} does it at its next sync. You confirm first.`}>
              {(tip) => (
                <button type="button" className="btn pri" aria-describedby={tip} aria-haspopup="dialog" disabled={!up.length && !down.length} onClick={() => setAsking("apply")}>
                  Upload {up.length} and write {down.length}…
                </button>
              )}
            </Tip>
            <Tip bare className="mm-tipw" text="Drops the list now, not after 7 days. Nothing is uploaded or written.">
              {(tip) => (
                <button type="button" className="btn" aria-describedby={tip} aria-haspopup="dialog" onClick={() => setAsking("discard")}>
                  Throw this list away…
                </button>
              )}
            </Tip>
          </div>
        </div>
        {need.length > 0 && (
          <div className="warnbar" data-testid="import-need">
            <span className="tx">
              <b>
                {plural(need.length, "file needs", "files need")} a tag before {need.length === 1 ? "it" : "they"} can go up:
              </b>{" "}
              {need.map((r) => stem(r.item.name)).join(", ")}.
            </span>
            <button type="button" className="btn sm" onClick={() => jump(upId)}>
              Show them
            </button>
          </div>
        )}
        <div className="mm-impmeta" data-testid="write-choice">
          <span>
            From the {folder?.projectName ?? harnessName(u.harness)} memory folder on {machine}.
          </span>
          {folder && (
            <>
              <span className="mm-impwhat">
                <span className="mm-flabel" id={`${id}-w`}>
                  Write to the folder
                </span>
                <span className="seg" role="group" aria-labelledby={`${id}-w`}>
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
              <Tip bare className="mm-tipw" text={`The harness on ${machine} may load this folder's index into every session. Pinned only keeps it smaller.`}>
                {(tip) => (
                  <button type="button" className="hint mm-idx" aria-describedby={tip}>
                    Index about {bytesOf(folder.pinnedOnly ? folder.index.pinned.bytes : folder.index.all.bytes)}
                  </button>
                )}
              </Tip>
            </>
          )}
        </div>
      </Panel>
      {err && asking === null && (
        <div className="errbox" role="alert">
          {err}
        </div>
      )}
      <div className="vh" role="status">
        {said}
      </div>

      <Section
        id={upId}
        title="1. Upload these files to the brain"
        help={`Files in the folder on ${machine} that the brain does not have yet. Each becomes a memory ${folder?.projectName ? `in ${folder.projectName}` : "of yours"} that your agents on every machine can find. Review a file to read or change it first. Each needs at least one tag.`}
      >
        <Panel>
          <div className="tw2">
            <table className="ptab mm-list mm-imp mm-fixed mm-cards" aria-label={`Files to upload from ${machine}`}>
              <colgroup>
                <col className="mm-w40" />
                <col className="mm-p38" />
                <col className="mm-p10" />
                <col className="mm-p27" />
                <col className="mm-p25" />
                <col className="mm-w104" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="chk">
                    <span className="vh">Upload</span>
                  </th>
                  <th scope="col">File</th>
                  <th scope="col">Type</th>
                  <th scope="col">Tags</th>
                  <th scope="col">Secret scan</th>
                  <th scope="col">
                    <span className="vh">Review</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const k = files.indexOf(r);
                  const secret = r.item.scan !== null;
                  return (
                    <tr key={r.item.pos} className={secret ? "mm-blocked" : undefined}>
                      <td className="chk">
                        <input type="checkbox" checked={r.include} disabled={secret} onChange={() => change(r.item.pos, { include: !r.include })} aria-label={`Upload ${r.item.name}`} />
                      </td>
                      <td className="name">
                        <div className="mm-cell">
                          <button type="button" className="mm-open mono" aria-haspopup="dialog" onClick={(e) => review(k, e.currentTarget)}>
                            {r.item.name}
                          </button>
                          {r.edited && <span className="hint">Edited by you</span>}
                          {!secret && <span className="mm-desc">{r.description}</span>}
                        </div>
                      </td>
                      <td className="mm-c" data-l="Type">
                        {r.type}
                      </td>
                      <td className="mm-c mm-tagcell" data-l="Tags">
                        {!secret && tagsOf(`imp:${r.item.pos}`, r)}
                      </td>
                      <td className="mm-c" data-l="Secret scan">
                        <ScanBadge scan={r.item.scan} machine={machine} />
                      </td>
                      <td className="n mm-c">
                        <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Review ${r.item.name}`} onClick={(e) => review(k, e.currentTarget)}>
                          {secret ? "Why?" : "Review"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {files.length > PAGE_SIZES[0]! && <Pager id={id} page={Math.min(page, pages)} pageSize={pageSize} total={files.length} onPage={setPage} onSize={(n) => (setPageSize(n), setPage(1))} />}
          <div className="mm-acts">
            <button type="button" className="btn sm" onClick={() => files.forEach((r) => r.item.scan === null && change(r.item.pos, { include: true }))}>
              Select all
            </button>
            <button type="button" className="btn sm" onClick={() => files.forEach((r) => r.item.scan === null && change(r.item.pos, { include: false }))}>
              Select none
            </button>
            <span className="hint" role="status">
              {up.length} selected to upload.
            </span>
          </div>
        </Panel>
      </Section>

      <Section
        id={writeId}
        title={`2. Write these memories into the folder on ${machine}`}
        help={`Memories the brain has that this folder does not. Writing them makes files in the folder, so agents on ${machine} load them like their own memory files. Leave one out and it stays in the brain only, where your agents still find it by search.`}
      >
        <Panel>
          <div className="tw2">
            <table className="ptab mm-list mm-fixed mm-cards" aria-label={`Memories to write on ${machine}`}>
              <colgroup>
                <col className="mm-w40" />
                <col className="mm-p50" />
                <col className="mm-p50" />
                <col className="mm-w104" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="chk">
                    <span className="vh">Write</span>
                  </th>
                  <th scope="col">Memory</th>
                  <th scope="col">Why the brain has it</th>
                  <th scope="col">
                    <span className="vh">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {writes.map((w) => (
                  <tr key={w.item.pos}>
                    <td className="chk">
                      <input type="checkbox" checked={w.include} onChange={() => change(w.item.pos, { include: !w.include })} aria-label={`Write ${w.item.title}`} />
                    </td>
                    <td className="name">
                      <div className="mm-cell">
                        <span className="mono">{w.item.title}.md</span>
                        <span className="mm-desc">{w.item.description}</span>
                      </div>
                    </td>
                    <td className="mm-c" data-l="Why">
                      {whyOf(w.item.origin)}
                    </td>
                    <td className="n mm-c">
                      {w.item.memoryId && (
                        <a className="btn sm" href={hashOf({ view: "memory", id: w.item.memoryId })} aria-label={`Open ${w.item.title}`}>
                          Open
                        </a>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      </Section>

      {open !== null && files[open] && (
        <Review
          files={files}
          k={open}
          machine={machine}
          memoryMode={u.memoryMode}
          counts={counts}
          tagsOf={tagsOf}
          change={change}
          onGo={setOpen}
          onClose={close}
        />
      )}
      {asking === "apply" && (
        <Ask
          id={`${id}-yes`}
          title="Apply this sync?"
          text={
            u.memoryMode
              ? `${plural(up.length, "file becomes a memory", "files become memories")} of yours now. Nothing on ${machine} is changed. Files you left out stay where they are.`
              : `${machine} uploads ${plural(up.length, "file", "files")} to the brain and writes ${written} into its folder, at its next sync. Files you left out stay where they are.`
          }
          yes={`Upload ${up.length} and write ${down.length}`}
          yesFirst
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void apply()}
        />
      )}
      {asking === "discard" && (
        <Ask
          id={`${id}-no`}
          title="Throw this list away?"
          text={`The list is dropped now, not after 7 days. Nothing is uploaded, written or deleted, and the files stay in the folder on ${machine}. The folder's next first sync makes a new list.`}
          yes="Throw it away"
          yesFirst
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() => void discard()}
        />
      )}
    </div>
  );
}

function Field({ label, id, children }: { label: string; id?: string; children: ReactNode }) {
  return (
    <div className="f mm-gap">
      {id ? <label htmlFor={id}>{label}</label> : <span className="mm-flabel">{label}</span>}
      {children}
    </div>
  );
}

/** One file at a time: read it or change it, step to the next, and say whether it is uploaded. A file with a secret shows only why it stays. */
function Review({ files, k, machine, memoryMode, counts, tagsOf, change, onGo, onClose }: { files: Row[]; k: number; machine: string; memoryMode: boolean; counts: ReadonlyMap<string, number>; tagsOf: (ctx: string, r: Row) => ReactNode; change: (pos: number, patch: Draft) => void; onGo: (k: number) => void; onClose: () => void }) {
  const r = files[k]!;
  const { item } = r;
  const [editing, setEditing] = useState(false);
  const desc = useRef<HTMLInputElement>(null);
  const secret = item.scan !== null;
  const edit = (patch: Draft) => change(item.pos, { ...patch, edited: true });
  useEffect(() => {
    if (editing) desc.current?.focus();
  }, [editing]);
  const go = (to: number) => {
    setEditing(false);
    onGo(to);
  };
  return (
    <Modal
      titleId="imp-rv-t"
      title={<span className="mono">{item.name}</span>}
      sub={`File ${k + 1} of ${files.length} from ${machine}${r.edited ? ". Edited by you" : ""}`}
      className="sm mm-wide"
      wrapClass="adminv"
      onClose={onClose}
    >
      <div className="sbody">
        {!secret && (
          <div className="mm-row2 mm-rvbar">
            <span className="seg" role="group" aria-label="View">
              <button type="button" aria-pressed={!editing} onClick={() => setEditing(false)}>
                Read
              </button>
              <button type="button" aria-pressed={editing} onClick={() => setEditing(true)}>
                Edit
              </button>
            </span>
            <label className="mm-check">
              <input type="checkbox" checked={r.include} onChange={() => change(item.pos, { include: !r.include })} /> Upload this file
            </label>
          </div>
        )}
        {secret ? (
          <div className="callout mm-ask">
            <IconWarn className="wicon" />
            <p>
              This file matches the secret pattern “{item.scan}”, so it is not uploaded and its text is not shown. Remove the secret from the file on {machine}, and the next sync checks it again.
            </p>
          </div>
        ) : editing ? (
          <form key={item.pos} onSubmit={(e) => e.preventDefault()} noValidate>
            <div className="f">
              <span className="mm-flabel">Title</span>
              <span className="mono">{item.title}</span>
              <span className="hint">The title is the file name.</span>
            </div>
            <Field label="Description" id="imp-rv-desc">
              <input ref={desc} id="imp-rv-desc" className="field" value={r.description} onChange={(e) => edit({ description: e.target.value })} />
              <span className="hint">
                <Count len={r.description.length} max={LIMIT.desc} />
              </span>
            </Field>
            <Field label="Type" id="imp-rv-type">
              <select id="imp-rv-type" className="field mm-short" value={r.type} onChange={(e) => edit({ type: e.target.value })}>
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </Field>
            <Field label="Tags">
              <TagField ctx={`impd:${item.pos}`} tags={r.tags} label={item.name} canEdit form counts={counts} onChange={(tags) => edit({ tags })} />
            </Field>
            <Field label="Text" id="imp-rv-body">
              <textarea id="imp-rv-body" className="field mm-tall" value={r.body} onChange={(e) => edit({ body: e.target.value })} />
              <span className="hint">
                <Count len={r.body.length} max={LIMIT.body} />
              </span>
            </Field>
            <p className="hint">{memoryMode ? `What you change here is what is saved. Files on ${machine} are not changed.` : "What you change here is what is uploaded, and the next sync writes it back to the file."}</p>
          </form>
        ) : (
          <>
            <dl className="kv">
              <div className="kvrow">
                <dt>Type</dt>
                <dd>{r.type}</dd>
              </div>
              <div className="kvrow">
                <dt>Description</dt>
                <dd>{r.description}</dd>
              </div>
              <div className="kvrow">
                <dt>Size</dt>
                <dd>
                  <Count len={r.body.length} max={LIMIT.body} />
                </dd>
              </div>
              <div className="kvrow">
                <dt>Secret scan</dt>
                <dd>
                  <ScanBadge scan={null} machine={machine} />
                </dd>
              </div>
            </dl>
            <Field label="Tags">{tagsOf(`impv:${item.pos}`, r)}</Field>
            <div className="mm-quote mm-gap">
              <div className="mm-body">
                <Md text={r.body} targets={NO_LINKS} />
              </div>
            </div>
          </>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn" disabled={k === 0} aria-label="Back to the previous file" onClick={() => go(k - 1)}>
          Back
        </button>
        <button type="button" className="btn" disabled={k === files.length - 1} aria-label="Next file" onClick={() => go(k + 1)}>
          Next
        </button>
        <span className="grow" />
        <button type="button" className="btn pri" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
