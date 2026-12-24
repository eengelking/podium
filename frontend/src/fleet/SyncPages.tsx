// The sync of the brain with memory files, in My memories (#1411, SPEC 13.5 and 13.8, mockup/podium-my-memories.html "Paused syncs" and "Conflicts"; Import is ImportPage.tsx): a sync that stopped before a mass change, and
// a memory that changed in two places at once. It is the person's own data and the routes refuse anyone else, an Admin included.
import { useCallback, useRef, useState } from "react";
import { Pager, PAGE_SIZES } from "./admin/Pager";
import { PageHeader, Panel } from "./admin/Page";
import { Blank } from "./components/Blank";
import { IconWarn } from "./components/Icons";
import { ConflictCard } from "./ConflictCard";
import { Modal } from "./components/Modal";
import { Tip } from "./components/Tip";
import { untilWord } from "./MemoryListDialogs";
import { hashOf, plural, raiseSaid, refusalOf, useLive } from "./memoriesView";
import { whenOf } from "./recordLines";
import type { ImportUpload, SyncApi, SyncConflictRow } from "./respondApi";

/** The harness's own name for the person. */
export const harnessName = (h: string): string => (h === "claude-code" ? "Claude Code" : h === "opencode" ? "OpenCode" : h);
const folderWords = (u: { harness: string; machine: string }): string => `the ${harnessName(u.harness)} memory folder on ${u.machine}`;

/** What waits on the person in this area, for the menu's counts: the first syncs, the paused ones and the conflicts. */
export function useSyncCounts(api: SyncApi, rev: number, on: boolean): { imports: number; paused: number; conflicts: number } {
  const [n, setN] = useState({ imports: 0, paused: 0, conflicts: 0 });
  const load = useCallback(async () => {
    if (!on) return;
    try {
      const [i, c] = await Promise.all([api.waiting(), api.conflicts()]);
      // A first sync that was applied waits for its machine, not for the person.
      setN({ imports: i.uploads.filter((u) => u.kind === "import" && !u.applied).length,paused:i.uploads.filter((u) => u.kind === "pause").length, conflicts: c.conflicts.length });
    } catch {
      // A count that cannot be read is not shown as zero: the page says why when it is opened.
    }
  }, [api, on]);
  useLive(rev, load, String(on));
  return n;
}

/** The memories that have an open conflict, by memory id (#1677): a list row says "Conflict" and a memory's page carries the bar. A list that cannot be read marks nothing; the Conflicts page says why. */
export function useOpenConflicts(api: SyncApi, rev: number): Map<string, SyncConflictRow> {
  const [rows, setRows] = useState<Map<string, SyncConflictRow>>(new Map());
  const load = useCallback(async () => {
    try {
      setRows(new Map((await api.conflicts()).conflicts.map((c) => [c.memoryId, c])));
    } catch {
      setRows(new Map());
    }
  }, [api]);
  useLive(rev, load, "open-conflicts");
  return rows;
}

/** The dialogs of this area ask first and put the focus on their safe button. The answer is drawn before Cancel, as every dialog of the board does. */
export function Ask(props: { id: string; title: string; text: string; yes: string; danger?: boolean; busy: boolean; err: string; onYes: () => void; onNo: () => void }) {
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
        <button type="button" className={props.danger ? "btn bad" : "btn pri"} disabled={props.busy} onClick={props.onYes}>
          {props.yes}
        </button>
        <button ref={no} type="button" className="btn" onClick={props.onNo}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** The lists as the server holds them, read again when the stream's counter moves. */
export function useImports(api: SyncApi, rev: number): { uploads: ImportUpload[] | null; err: string; reload: () => Promise<void> } {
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
  const one = n === 1;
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
          <Tip bare className="mm-tipw" text={`${one ? "It goes" : "They go"} to Recently deleted, where you can restore ${one ? "it" : "them"} for 30 days. Your other machines remove their ${one ? "copy" : "copies"} at their next sync.`}>
            {(d) => (
              <button type="button" className="btn bad" aria-haspopup="dialog" aria-describedby={d} onClick={() => setAsking("yes")}>
                Yes, delete the {plural(n, "memory", "memories")}…
              </button>
            )}
          </Tip>
          <Tip bare className="mm-tipw" text={`Nothing is deleted. ${u.machine} writes the ${one ? "file" : "files"} back at its next sync. Choose this if the folder was moved, cleared or is a fresh checkout.`}>
            {(d) => (
              <button type="button" className="btn" aria-haspopup="dialog" aria-describedby={d} onClick={() => setAsking("no")}>
                No, keep the {plural(n, "memory", "memories")}…
              </button>
            )}
          </Tip>
        </div>
      </div>
      {asking === "yes" && (
        <Ask
          id={`${id}-yes`}
          title={`Delete the ${plural(n, "memory", "memories")}?`}
          text={`${one ? "It waits" : "They wait"} in Recently deleted, where you can restore ${one ? "it" : "them"}, until ${untilWord(Date.now())}. Your other machines remove their ${one ? "copy" : "copies"} at their next sync.`}
          yes={`Delete the ${plural(n, "memory", "memories")}`}
          danger
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() =>
            void run(async () => {
              await api.approve(u.id, { all: true });
              raiseSaid({ id: `paused-${u.id}`, title: `${plural(n, "memory", "memories")} deleted`, text: `${one ? "It is" : "They are"} in Recently deleted until ${untilWord(Date.now())}.`, href: { label: "Open Recently deleted", href: hashOf({ view: "trash" }) } });
            })
          }
        />
      )}
      {asking === "no" && (
        <Ask
          id={`${id}-no`}
          title={`Keep the ${plural(n, "memory", "memories")}?`}
          text={`Nothing is deleted. ${u.machine} writes the ${plural(n, "file", "files")} back at its next sync.`}
          yes={`Keep the ${plural(n, "memory", "memories")}`}
          busy={busy}
          err={err}
          onNo={() => setAsking(null)}
          onYes={() =>
            void run(async () => {
              await api.discard(u.id);
              raiseSaid({ id: `paused-${u.id}`, title: "Kept", text: `${u.machine} writes the ${one ? "file" : "files"} back at its next sync.` });
            })
          }
        />
      )}
    </article>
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
  const [paging, setPaging] = useState({ page: 1, pageSize: PAGE_SIZES[0]! });
  const pages = list ? Math.max(1, Math.ceil(list.length / paging.pageSize)) : 1;
  const page = Math.min(paging.page, pages);
  const shown = list ? list.slice((page - 1) * paging.pageSize, page * paging.pageSize) : [];
  const open = list ? (list.find((c) => c.id === selected) ?? shown[0] ?? null) : null;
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
                <table className="ptab mm-list mm-fixed mm-cards" aria-label="Conflicts">
                  <colgroup>
                    <col className="mm-p50" />
                    <col className="mm-p25" />
                    <col className="mm-p25" />
                    <col className="mm-w110" />
                  </colgroup>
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
                    {shown.map((c) => (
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
              <Pager id="conflicts" page={page} pageSize={paging.pageSize} total={list.length} onPage={(n) => setPaging({ ...paging, page: n })} onSize={(n) => setPaging({ page: 1, pageSize: n })} />
            </Panel>
          )}
          {open && <ConflictCard key={open.id} row={open} api={api} onDone={reload} />}
        </>
      )}
    </>
  );
}
