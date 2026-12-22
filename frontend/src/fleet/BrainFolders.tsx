// The Folders tab of a machine's Memories window (#1411, SPEC 13.5 and 13.8, mockup/podium-my-reporters-brain.html "foldersTab"): each memory folder of the machine, the project it maps to, Include Global memories, what to write to it
// (everything or the pinned ones, with the size of the index each makes), and where it stands: waiting for its first sync, paused, not found where it was (re-linked here, never guessed), with no project, or up to date.
// It is the person's own: the server lists only their folders and refuses the admin secret. A folder shows once the machine has planned a sync for it, so there is none to show before the first session.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Pager, PAGE_SIZES } from "./admin/Pager";
import { CancelButton } from "./components/CancelButton";
import { IconCheck, IconClock, IconOff, IconWarn, IconX } from "./components/Icons";
import { raiseSaid, refusalOf } from "./memoriesView";
import { whenOf } from "./recordLines";
import type { BrainReporter, SyncApi, SyncFolder, SyncFolderChoice } from "./respondApi";

const ORDER: Record<SyncFolder["state"], number> = { moved: 0, first: 1, paused: 2, noproject: 3, ok: 4 };
const kb = (bytes: number): string => (bytes < 1024 ? `${bytes} bytes` : `${(bytes / 1024).toFixed(1)} KB`);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The state of a folder as a badge and what to do about it. `relink` is the caller's Re-link button, and `synced` its line under a folder that is up to date. */
export function FolderState({ f, relink, synced }: { f: SyncFolder; relink: ReactNode; synced?: ReactNode }) {
  if (f.state === "first")
    return (
      <div className="mm-stcell">
        <span className="badge soon">
          <IconClock />
          First sync waits for you
        </span>
        <a className="btn sm mm-dd" href="#/me/memories/import">
          Open Import
        </a>
      </div>
    );
  if (f.state === "paused")
    return (
      <div className="mm-stcell">
        <span className="badge serious">
          <IconWarn />
          Paused
        </span>
        <a className="btn sm mm-dd" href="#/me/memories/paused">
          Open Paused syncs
        </a>
      </div>
    );
  if (f.state === "moved")
    return (
      <div className="mm-stcell">
        <span className="badge bad">
          <IconX />
          Not found where it was
        </span>
        {relink}
      </div>
    );
  if (f.state === "noproject")
    return (
      <div className="mm-stcell">
        <span className="badge off">
          <IconOff />
          No project
        </span>
        <span className="hint mm-dd">It does not sync until you name one.</span>
      </div>
    );
  return (
    <div className="mm-stcell">
      <span className="badge ok">
        <IconCheck />
        Up to date
      </span>
      {synced}
    </div>
  );
}

/** How many folders wait for the person: one not found where it was, or one whose first sync waits (the count on the Folders tab, mockup `folderNeeds`). */
export const foldersNeedingYou = (rows: readonly Pick<SyncFolder, "state">[]): number => rows.filter((f) => f.state === "moved" || f.state === "first").length;

/** The folders in the order every list draws them: the ones that need the person first. */
export const sortedFolders = (rows: readonly SyncFolder[]): SyncFolder[] => [...rows].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.label.localeCompare(b.label) || a.folderId.localeCompare(b.folderId));
const folderRef = (f: SyncFolder) => ({ reporterKey: f.reporterKey, harness: f.harness, folderId: f.folderId });
const why = (e: unknown) => refusalOf(e).replace(/\.$/, "");

/** One read of the person's memory folders, read again when `rev` moves, and the changes to one. With `reporterKey` it holds that machine's folders only; `onRows` is told each list read. */
export function useSyncFolders(api: SyncApi, rev: unknown, reporterKey?: string, onRows?: (rows: SyncFolder[]) => void) {
  const [rows, setRows] = useState<SyncFolder[] | null>(null);
  const [projects, setProjects] = useState<{ id: number; name: string }[]>([]);
  const [err, setErr] = useState("");
  /** The read's own error, which a good read takes back; a change's stays until the next change. */
  const [readErr, setReadErr] = useState("");
  const [said, setSaid] = useState("");
  const load = useCallback(async () => {
    try {
      const out = await api.folders();
      const mine = reporterKey === undefined ? out.folders : out.folders.filter((f) => f.reporterKey === reporterKey);
      setRows(mine);
      setProjects(out.projects);
      setReadErr("");
      onRows?.(mine);
    } catch (e) {
      setReadErr(refusalOf(e));
    }
  }, [api, reporterKey, onRows]);
  useEffect(() => {
    void load();
  }, [load, rev]);
  // `card` is the lower-right card's line, for the changes the board draws one for (#1683).
  const choose = async (f: SyncFolder, change: SyncFolderChoice, words: string, card?: string) => {
    setErr("");
    try {
      await api.setFolder(folderRef(f), change);
      setSaid(words);
      if (card) raiseSaid({ id: `folder-${f.folderId}`, title: "Folder updated", text: card });
    } catch (e) {
      setErr(`Could not save the change: ${why(e)}. Nothing changed.`);
    }
    await load();
  };
  /** Re-links a folder that moved to `to`. `projectId` is a project chosen with it, saved on the folder it is now. */
  const relink = async (f: SyncFolder, to: string, projectId?: number | null): Promise<boolean> => {
    setErr("");
    let now: string;
    try {
      now = (await api.relink(folderRef(f), to)).folderId;
    } catch (e) {
      setErr(`Could not re-link the folder: ${why(e)}. Nothing changed.`);
      await load();
      return false;
    }
    setSaid("Folder re-linked. Its next sync compares it with the brain as before.");
    raiseSaid({ id: `folder-${f.folderId}`, title: "Folder re-linked", text: "Its next sync compares the folder with the brain as before." });
    if (projectId !== undefined && projectId !== f.projectId) {
      try {
        await api.setFolder({ ...folderRef(f), folderId: now }, { projectId });
      } catch (e) {
        setErr(`The folder is re-linked, but its project could not be saved: ${why(e)}.`);
      }
    }
    await load();
    return true;
  };
  return { rows, projects, err: err || readErr, said, choose, relink };
}

/** The folders of one machine. `escape` is where the window asks whether Esc closed a question here first. `onRows` is told each list read, so the window's tab count follows it. */
export function FolderList({ r, api, rev, escape, onRows, target: marked, shownMark: held }: { r: BrainReporter; api: SyncApi; rev: unknown; escape: { current: (() => boolean) | null }; onRows?: (rows: SyncFolder[]) => void; target?: string; shownMark?: { current: boolean } }) {
  const { rows, projects, err, said, choose, relink: relinkTo } = useSyncFolders(api, rev, r.key, onRows);
  const [asking, setAsking] = useState<string | null>(null);
  const [target, setTarget] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  escape.current = () => {
    if (asking === null) return false;
    setAsking(null);
    return true;
  };
  const relink = async (f: SyncFolder) => {
    if (await relinkTo(f, target)) setAsking(null);
  };
  // The row the Brain cell named: its page is opened, it is scrolled to and its control takes the focus, once: the window holds `shownMark`, since this list is made anew each time its tab is opened.
  const markedRow = useRef<HTMLTableRowElement>(null);
  const own = useRef(false);
  const shownMark = held ?? own;
  const at = marked && rows ? sortedFolders(rows).findIndex((f) => f.folderId === marked) : -1;
  useEffect(() => {
    if (at >= 0 && !shownMark.current) setPage(Math.floor(at / pageSize) + 1);
  }, [at, pageSize]);
  useEffect(() => {
    const row = markedRow.current;
    if (!row || shownMark.current) return;
    shownMark.current = true;
    row.scrollIntoView?.({ block: "center" });
    (row.querySelector<HTMLElement>('[data-l="State"] button') ?? row.querySelector<HTMLElement>("select:not([disabled])"))?.focus();
  });
  if (!rows) return err ? <div className="err" role="alert">{err}</div> : <p className="hint">Loading…</p>;
  if (rows.length === 0)
    return (
      <div className="none">
        <b>No folders yet</b>
        <p className="hint">A folder shows here after the next session on this machine.</p>
      </div>
    );
  const sorted = sortedFolders(rows);
  // No pager under the smallest page, so a page left past the end by a shrinking list is read as the first.
  const paged = sorted.length > PAGE_SIZES[0]!;
  const shown = paged ? sorted.slice((page - 1) * pageSize, page * pageSize) : sorted;
  return (
    <>
      <p className="mm-what mm-gap0">Each memory folder on this machine, mapped to the project of its repository. Only your own memories are written; a project memory never is.</p>
      {sorted
        .filter((f) => f.state === "first")
        .map((f) => (
          <div className="mm-first" key={f.folderId} data-testid="first-sync-note">
            <h3 className="mm-h3 mm-pad0">Before the first sync of {f.label.replace(/^The /, "the ")}</h3>
            <p className="mm-warnline">
              <IconWarn />
              What is written there may be loaded by the harness into every session.
            </p>
            <p className="mm-what">
              Nothing is written or uploaded until you approve it in Import. <b>Everything:</b> {kb(f.index.all.bytes)} of index. <b>Pinned only:</b> {kb(f.index.pinned.bytes)} of index. Claude Code documents a limit of
              200 lines or 25 KB for its index. Memories left off disk are still found by search.
            </p>
          </div>
        ))}
      <div className="tw2">
        <table className="ptab mm-list mm-fixed mm-cards mm-folders" aria-label="Memory folders on this machine" data-testid="folders">
          <colgroup>
            <col className="c1" />
            <col className="c2" />
            <col className="c3" />
            <col className="c4" />
            <col className="c5" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col">Folder</th>
              <th scope="col">Project</th>
              <th scope="col">Include Global memories</th>
              <th scope="col">Write to it</th>
              <th scope="col">State</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((f) => {
              const gone = f.state === "moved";
              const id = `fp-${f.folderId}`;
              return (
                <Fragment key={f.folderId}>
                  <tr ref={f.folderId === marked ? markedRow : undefined} className={f.folderId === marked ? "mm-target" : undefined}>
                    <td className="name">
                      <b>{f.label}</b>
                    </td>
                    <td className="mm-c" data-l="Project">
                      <label className="vh" htmlFor={id}>
                        Project for {f.label}
                      </label>
                      <select
                        id={id}
                        className="field sm mm-projsel"
                        disabled={gone}
                        value={f.projectId ?? ""}
                        onChange={(e) => {
                          const to = e.target.value === "" ? null : Number(e.target.value);
                          const name = projects.find((p) => p.id === to)?.name ?? "that project";
                          void choose(f, { projectId: to }, to === null ? "The folder has no project, so it does not sync." : `The folder maps to ${name} from its next sync.`, `It maps to ${to === null ? "no project" : name} from its next sync.`);
                        }}
                      >
                        <option value="">Not set</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="mm-c" data-l="Include Global memories">
                      <span className="sw">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={f.includeGlobal}
                          aria-label={`Include Global memories in ${f.label}`}
                          disabled={gone}
                          onClick={() => void choose(f, { includeGlobal: !f.includeGlobal }, f.includeGlobal ? "Your Global memories stop being written there. Files already there stay." : "Your Global memories are written there too, at the next sync.", f.includeGlobal ? "Your Global memories stop being written here. Files already there stay." : "Your Global memories are written into this folder too, at its next sync.")}
                        />
                        <span>{f.includeGlobal ? "On" : "Off"}</span>
                      </span>
                    </td>
                    <td className="mm-c" data-l="Write to it">
                      <span className="seg mm-segw" role="group" aria-label={`What to write to ${f.label}`}>
                        {([false, true] as const).map((pinned) => (
                          <button
                            key={String(pinned)}
                            type="button"
                            aria-pressed={f.pinnedOnly === pinned}
                            disabled={gone}
                            onClick={() => f.pinnedOnly !== pinned && void choose(f, { pinnedOnly: pinned }, pinned ? "Pinned memories only are written at the next sync." : "Everything is written at the next sync.")}
                          >
                            {pinned ? "Pinned only" : "Everything"}
                          </button>
                        ))}
                      </span>
                      <span className="hint mm-dd">Index: {kb(f.pinnedOnly ? f.index.pinned.bytes : f.index.all.bytes)}.</span>
                    </td>
                    <td className="mm-c" data-l="State">
                      <FolderState
                        f={f}
                        synced={<span className="hint mm-dd">{f.lastSynced === null ? "Not synced yet." : `Synced ${whenOf(f.lastSynced)}.`}</span>}
                        relink={
                          <button
                            type="button"
                            className="btn sm mm-dd"
                            aria-haspopup="dialog"
                            title="Tell the sync where the folder is now, so it does not treat its files as new."
                            onClick={() => {
                              setAsking(f.folderId);
                              setTarget(f.relinkTo[0]?.folderId ?? "");
                            }}
                          >
                            Re-link…
                          </button>
                        }
                      />
                    </td>
                  </tr>
                  {asking === f.folderId && (
                    <tr className="confirmrow">
                      <td colSpan={5}>
                        <div className="callout mm-ask" role="group" aria-labelledby="relink-t" data-testid="relink-ask">
                          <IconWarn className="wicon" />
                          <div>
                            <h3 id="relink-t">Re-link a folder that moved</h3>
                            <p>The sync no longer finds this folder where it was, so it deletes nothing and waits. Choose where it is now. Its memories stay as they are.</p>
                            {f.relinkTo.length === 0 ? (
                              <p>
                                <b>No other folder of this machine is there yet.</b> Start a session in the folder's new place, and it shows here.
                              </p>
                            ) : (
                              <div className="f">
                                <label htmlFor="rl">The folder now</label>
                                <select id="rl" className="field" value={target} onChange={(e) => setTarget(e.target.value)}>
                                  {f.relinkTo.map((o) => (
                                    <option key={o.folderId} value={o.folderId}>
                                      {o.label} ({plural(o.files, "file", "files")})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                            <p className="row2">
                              <button type="button" className="btn pri" disabled={f.relinkTo.length === 0 || target === ""} onClick={() => void relink(f)}>
                                Re-link
                              </button>
                              <CancelButton onClick={() => setAsking(null)} />
                            </p>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager id="folders" page={page} pageSize={pageSize} total={sorted.length} onPage={setPage} onSize={(n) => (setPageSize(n), setPage(1))} />
      <p className="hint mm-gap">Include Global memories writes your Global memories into that folder too. Off by default.</p>
      {err && (
        <div className="err" role="alert">
          {err}
        </div>
      )}
      <p className="vh" role="status">
        {said}
      </p>
    </>
  );
}

// A reporter's own Esc handler is kept by reference, so the window can ask it first.
export const useEscape = (): { current: (() => boolean) | null } => useRef<(() => boolean) | null>(null);
