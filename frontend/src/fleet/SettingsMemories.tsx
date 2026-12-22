// Settings > Memories of My memories (#1689, SPEC 13.8, mockup/podium-align-my-memories.html sections 28 and 29): which of the person's machines use the brain, in which mode, and how each machine's memory folders sync with it.
// The switches are the ones of the My reporters Memories window: the same read, the same routes and the same consent rules, so a change in either place is the same change. Turning access on says first what it allows.
import { useState } from "react";
import "./chat.css";
import { MEMORY_MODE_LIMITS, type BrainMode } from "../../../plugin/core/protocol";
import { SYNC_LOCAL_CHANGES_MAX, SYNC_TRASHES_DAY_MAX, SYNC_TRASHES_MAX } from "../../../plugin/core/brainSync";
import { PageHeader, Panel, Section } from "./admin/Page";
import { Pager } from "./admin/Pager";
import { FolderState, sortedFolders, useSyncFolders } from "./BrainFolders";
import { Seg, SYNC_ASK, useBrainAccess, type BrainState, type SessionHarness } from "./BrainSwitches";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { Tip } from "./components/Tip";
import { PickBox } from "./MemoryListParts";
import { agoWord } from "./memoryListModel";
import { harnessesOnMachine } from "./pluginOptions";
import type { BrainReporter, BrainSwitchesApi, SyncApi, SyncDirection, SyncFolder } from "./respondApi";

const LEAD = "Which of your machines use the brain, in which mode, and how each machine's memory folders sync with it. These are the same switches as in My reporters: change one here or there.";

type Brain = "off" | "read" | "readwrite";
type Mode = Exclude<BrainMode, "off">;
/** A choice of one of a machine's three switches. */
type Choice = { key: string } & ({ sw: "brain"; to: Brain } | { sw: "mode"; to: Mode } | { sw: "sync"; to: SyncDirection });
/** The question a choice asks first. */
interface Question {
  title: string;
  text: string;
  note: string;
  yes: string;
}

/** The sync a machine really does: none with the brain off, and none in memory mode. The choice itself is kept. */
const dirOf = (r: BrainReporter): SyncDirection => (!r.on || r.mode === "memory" ? "off" : r.syncDirection);

/** The page to show: a list that shrank under the one chosen is read at its last page. */
const pageWithin = (page: number, pageSize: number, total: number): number => Math.min(page, Math.max(1, Math.ceil(total / pageSize)));

const waitingNote =(n: number): string => (n === 1 ? "1 saved change still waits in its outbox. It is not sent." : `${n} saved changes still wait in its outbox. They are not sent.`);

/** What a choice asks before it happens (the board's section 29), or null when it just happens: lowering access asks nothing. */
export function questionFor(r: BrainReporter, c: Choice): Question | null {
  const m = r.machine;
  const leavesMemory = r.on && r.mode === "memory" && ((c.sw === "brain" && c.to === "off") || (c.sw === "mode" && c.to === "sync"));
  const note = leavesMemory && r.outbox ? waitingNote(r.outbox) : "";
  const on = (title: string, text: string): Question => ({ title, text, note, yes: "Turn it on" });
  if (c.sw === "brain") {
    if (c.to === "off") return note ? { title: `Turn the brain off on ${m}?`, text: "Its offline copy is removed.", note, yes: "Turn it off" } : null;
    if (c.to === "read")
      return r.on && r.access === "readwrite" ? null : on(`Let agents on ${m} read memories?`, "Agents there can search your memories and the project memories of the project they work in, and open them. They cannot save new ones.");
    return on(`Let agents on ${m} read and write memories?`, "Agents there can also save what they learn as your personal memories, and change your memories. A change to a project memory is a request that a maintainer decides.");
  }
  if (c.sw === "mode") {
    if (c.to === "memory")
      return on(
        `Use the brain as the memory on ${m}?`,
        `When a session starts, memory names and descriptions load into it. Every prompt you send there is searched and the search text is stored for you for ${MEMORY_MODE_LIMITS.queryDays} days. The machine keeps a dated copy for outages. Folders stop syncing. Turn the harness's own memory off on the machine: Harness memory, under this machine's Memories button in My reporters, says how, and whether it is off. You are offered a one-time import.`,
      );
    return {
      title: `Use Sync on ${m} instead of Memory?`,
      text: "Memories no longer load at session start and prompts are no longer searched. The offline copy on the machine is removed. If you turned the harness's own memory off, turn it back on, or it will not load synced files.",
      note,
      yes: "Use Sync",
    };
  }
  if (c.to === "off") return null;
  const [title, text] = SYNC_ASK[c.to];
  return on(title.replace("{m}", m), text);
}

function apply(state: BrainState, r: BrainReporter, c: Choice) {
  if (c.sw === "brain") return void (c.to === "off" ? state.setOn(r, false) : state.setAccess(r, c.to));
  if (c.sw === "mode") return void state.setMode(r, c.to);
  return void state.setSyncDirection(r, c.to);
}

export function SettingsMemoriesPage({ api, sync, brainOn, rev, sessions, now }: { api: BrainSwitchesApi; sync: SyncApi; brainOn: boolean; rev: number; sessions: ReadonlyArray<SessionHarness>; now: number }) {
  const state = useBrainAccess(api, true, brainOn, rev);
  const folders = useSyncFolders(sync, rev);
  const head = <PageHeader title="Memories" lead={LEAD} />;
  const { data, loadErr } = state;
  if (!data)
    return (
      <>
        {head}
        <Panel>
          {loadErr ? (
            <div className="errbox" role="alert">
              Could not load your machines: {loadErr}
            </div>
          ) : (
            <p className="hint mm-pad">Loading…</p>
          )}
        </Panel>
      </>
    );
  const adminOff = !data.on;
  return (
    <>
      {head}
      {adminOff && (
        <Panel>
          <div className="warnbar" role="status">
            <span className="tx">
              <b>Your Admin has not turned the brain on for this server.</b> Your agents cannot save or find memories until they do. What you see here stays as it is.
            </span>
          </div>
        </Panel>
      )}
      {!adminOff && data.reporters.length > 0 && data.reporters.every((r) => !r.on) && (
        <Panel>
          <div className="mm-pad mm-intro">
            <h2>The brain is off on all your machines</h2>
            <p>
              Turn it on for one machine below. Its agents can then find memories (Read), or find and save them (Read and write). Nothing is shared with anyone until you share it, and syncing a memory folder is a separate switch whose first sync you check
              before anything changes.
            </p>
          </div>
        </Panel>
      )}
      <Machines state={state} reporters={data.reporters} adminOff={adminOff} folders={folders.rows} sessions={sessions} now={now} />
      <Folders folders={folders} reporters={data.reporters} adminOff={adminOff} />
      <Fixed />
    </>
  );
}

const Why = ({ text }: { text: string }) => (text ? <span className="hint mm-dd">{text}</span> : null);

/** The note under a switch that is off for a reason, or empty. */
function brainWhy(r: BrainReporter, adminOff: boolean): string {
  if (r.refused) return "Podium refuses this reporter.";
  if (adminOff) return "Waiting for your Admin.";
  if (r.option === "off") return "This machine does not allow the brain. Its brain option is off.";
  return r.option === null ? "This machine has not said what it allows yet." : "";
}
function modeWhy(r: BrainReporter, adminOff: boolean): string {
  if (adminOff || r.option === "off" || r.refused) return "";
  if (!r.on) return "Turn Brain on first.";
  return r.option === "sync" ? "Memory is not allowed there." : "";
}
function syncWhy(r: BrainReporter, adminOff: boolean, folderless: boolean): string {
  if (adminOff || r.option === "off" || !r.on || r.refused) return "";
  if (r.mode === "memory") return "Memory mode does not sync.";
  return folderless ? "OpenCode has no memory folder." : "";
}

/** The Last synced cell: the latest sync of any of the machine's folders. */
function syncedWords(r: BrainReporter, folders: SyncFolder[] | null, now: number): string {
  if (dirOf(r) === "off") return "Not syncing";
  if (folders === null) return "…";
  const at = folders.filter((f) => f.reporterKey === r.key).reduce<number | null>((t, f) => (f.lastSynced !== null && (t === null || f.lastSynced > t) ? f.lastSynced : t), null);
  return at === null ? "never" : agoWord(at, now);
}

function MachineRow({ r, adminOff, sessions, synced, onChoose }: { r: BrainReporter; adminOff: boolean; sessions: ReadonlyArray<SessionHarness>; synced: string; onChoose: (choice: Choice, from: HTMLButtonElement) => void }) {
  // A refused reporter is read-only, as the server holds it (#1693).
  const no = r.option === "off" || !!r.refused;
  const off = !r.on;
  const harnesses = harnessesOnMachine(sessions, r.key);
  const folderless = harnesses.length > 0 && !harnesses.includes("claude-code");
  return (
    <tr>
      <td className="name">
        <b title={r.key}>{r.machine}</b>
      </td>
      <td className="mm-c" data-l="Brain">
        <Seg<Brain>
          label={`Brain on ${r.machine}`}
          options={[
            { id: "off", label: "Off" },
            { id: "read", label: "Read" },
            { id: "readwrite", label: "Read and write" },
          ]}
          value={off ? "off" : r.access}
          disabled={adminOff || no}
          onChange={(to, el) => onChoose({ key: r.key, sw: "brain", to }, el)}
        />
        <Why text={brainWhy(r, adminOff)} />
      </td>
      <td className="mm-c" data-l="Mode">
        <Seg<Mode>
          label={`Mode on ${r.machine}`}
          options={[
            { id: "sync", label: "Sync" },
            { id: "memory", label: "Memory", off: r.option === "sync" },
          ]}
          value={off ? "" : r.mode}
          disabled={adminOff || no || off}
          onChange={(to, el) => onChoose({ key: r.key, sw: "mode", to }, el)}
        />
        <Why text={modeWhy(r, adminOff)} />
      </td>
      <td className="mm-c" data-l="Sync">
        <Seg<SyncDirection>
          label={`Sync its memory folders, on ${r.machine}`}
          options={[
            { id: "off", label: "Off" },
            { id: "pull", label: "Pull", off: folderless },
            { id: "both", label: "Both ways", off: folderless },
          ]}
          value={dirOf(r)}
          disabled={adminOff || no || off || r.mode === "memory"}
          onChange={(to, el) => onChoose({ key: r.key, sw: "sync", to }, el)}
        />
        <Why text={syncWhy(r, adminOff, folderless)} />
      </td>
      <td className="mm-c muted" data-l="Last synced">
        {synced}
      </td>
    </tr>
  );
}

function Machines({ state, reporters, adminOff, folders, sessions, now }: { state: BrainState; reporters: BrainReporter[]; adminOff: boolean; folders: SyncFolder[] | null; sessions: ReadonlyArray<SessionHarness>; now: number }) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [asking, setAsking] = useState<{ choice: Choice; from: HTMLButtonElement } | null>(null);
  const asked = asking && reporters.find((r) => r.key === asking.choice.key);
  const question = asked && questionFor(asked, asking.choice);
  const choose = (r: BrainReporter, choice: Choice, from: HTMLButtonElement) => (questionFor(r, choice) ? setAsking({ choice, from }) : apply(state, r, choice));
  const close = () => {
    asking?.from.focus();
    setAsking(null);
  };
  const at = pageWithin(page, pageSize, reporters.length);
  const shown = reporters.slice((at - 1) * pageSize, at * pageSize);
  return (
    <Section id="set-mach" title="Your machines">
      <Panel>
        {reporters.length === 0 ? (
          <p className="hint mm-pad">A machine shows here once it reports with your name.</p>
        ) : (
          <div className="mm-tbox">
            <table className="ptab mm-list mm-fixed" data-testid="settings-machines">
              <caption className="vh">Your machines</caption>
              <colgroup>
                <col className="mm-p14" />
                <col className="mm-p28" />
                <col className="mm-p18" />
                <col className="mm-p27" />
                <col className="mm-p13" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Machine</th>
                  <th scope="col">Brain</th>
                  <th scope="col">Mode</th>
                  <th scope="col">Sync its memory folders</th>
                  <th scope="col">Last synced</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <MachineRow key={r.key} r={r} adminOff={adminOff} sessions={sessions} synced={syncedWords(r, folders, now)} onChoose={(choice, el) => choose(r, choice, el)} />
                ))}
              </tbody>
            </table>
            <Pager id="set-mach-pager" page={at}pageSize={pageSize} total={reporters.length} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
          </div>
        )}
        <div className="pm-note">
          <p className="hint">
            Read: agents find and use memories but cannot save new ones. Read and write: they also save what they learn. Sync mode: agents ask for memories with a tool, and the harness keeps its own memory. Memory mode: the brain is the harness&apos;s
            memory. Pull: the folder gets memories from the brain and never uploads. Both ways: the folder&apos;s own changes go up too. A session does the lower of these switches and the machine&apos;s own brain option.
          </p>
        </div>
      </Panel>
      {state.err && (
        <div className="err" role="alert">
          {state.err}
        </div>
      )}
      <p className="vh" role="status">
        {state.said}
      </p>
      {asking && asked && question && (
        <Modal titleId="set-ask-t" title={question.title} onClose={close} className="sm" wrapClass="adminv">
          <div className="sbody">
            <div className="callout mm-ask">
              <IconWarn className="wicon" />
              <p>{question.text}</p>
              {question.note && <p className="hint">{question.note}</p>}
            </div>
          </div>
          <div className="sfoot">
            <button type="button" className="btn pri" onClick={() => (close(), apply(state, asked, asking.choice))}>
              {question.yes}
            </button>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

const nameOfProject = (projects: readonly { id: number; name: string }[], id: number | null) => projects.find((p) => p.id === id)?.name ?? "";

function FolderRow({ f, n, machine, projects, adminOff, choose, onRelink }: {
  f: SyncFolder;
  n: number;
  machine: string;
  projects: readonly { id: number; name: string }[];
  adminOff: boolean;
  choose: ReturnType<typeof useSyncFolders>["choose"];
  onRelink: (from: HTMLButtonElement) => void;
}) {
  const locked = adminOff || f.state === "moved";
  const projectName = (id: number | null) => nameOfProject(projects, id);
  return (
    <tr>
      <td className="name">
        <b>{f.label}</b>
        <span className="hint mm-dd">on {machine}</span>
      </td>
      <td className="mm-c" data-l="Project">
        <PickBox
          id={`set-fp-${n}`}
          label="Project for this folder"
          hideLabel
          placeholder="Not set"
          one="project"
          many="projects"
          value={String(f.projectId ?? "")}
          shown={projectName(f.projectId)}
          disabled={locked}
          items={[{ value: "", name: "Not set", pin: true }, ...projects.map((p) => ({ value: String(p.id), name: p.name }))]}
          none={(x) => `No project matches “${x}”.`}
          onPick={(v) => {
            const to = v === "" ? null : Number(v);
            const name = to === null ? "no project" : projectName(to);
            void choose(f, { projectId: to }, to === null ? "The folder has no project, so it does not sync." : `The folder maps to ${name} from its next sync.`, `It maps to ${name} from its next sync.`);
          }}
        />
      </td>
      <td className="mm-c" data-l="Include Global">
        <span className="sw">
          <button
            type="button"
            role="switch"
            aria-checked={f.includeGlobal}
            aria-label="Include Global memories in this folder"
            disabled={locked}
            onClick={() => {
              const words = f.includeGlobal ? "Your Global memories stop being written here. Files already there stay." : "Your Global memories are written into this folder too, at its next sync.";
              void choose(f, { includeGlobal: !f.includeGlobal }, words, words);
            }}
          />
          <span>{f.includeGlobal ? "On" : "Off"}</span>
        </span>
      </td>
      <td className="mm-c" data-l="Write to it">
        <Seg<"all" | "pinned">
          label="What to write to this folder"
          options={[
            { id: "all", label: "Everything" },
            { id: "pinned", label: "Pinned only" },
          ]}
          value={f.pinnedOnly ? "pinned" : "all"}
          disabled={locked}
          onChange={(v) => void choose(f, { pinnedOnly: v === "pinned" }, v === "pinned" ? "Pinned memories only are written at the next sync." : "Everything is written at the next sync.")}
        />
      </td>
      <td className="mm-c" data-l="State">
        <FolderState
          f={f}
          relink={
            <Tip bare className="mm-tipw" text="Tell the sync where the folder is now, so it does not treat its files as new.">
              {(tip) => (
                <button
                  type="button"
                  className="btn sm mm-dd"
                  aria-haspopup="dialog"
                  aria-describedby={tip}
                  onClick={(e) => onRelink(e.currentTarget)}
                >
                  Re-link…
                </button>
              )}
            </Tip>
          }
        />
      </td>
    </tr>
  );
}

const fileCount = (n: number): string => `${n} memory ${n === 1 ? "file" : "files"}`;

function Folders({ folders, reporters, adminOff }: { folders: ReturnType<typeof useSyncFolders>; reporters: BrainReporter[]; adminOff: boolean }) {
  const { rows, projects, err, said, choose, relink } = folders;
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [moving, setMoving] = useState<{ id: string; to: string; project: number | null; from: HTMLButtonElement } | null>(null);
  const idOf = (f: SyncFolder) => `${f.reporterKey}|${f.harness}|${f.folderId}`;
  const syncing = new Map(reporters.filter((r) => dirOf(r) !== "off").map((r) => [r.key, r.machine]));
  const failed = err && (
    <div className="err" role="alert">
      {err}
    </div>
  );
  // No machine syncs, so there is no folder to show; a read that failed is still said.
  if (syncing.size === 0) return <>{failed}</>;
  const list = sortedFolders((rows ?? []).filter((f) => syncing.has(f.reporterKey)));
  const at = pageWithin(page, pageSize, list.length);
  const shown = list.slice((at - 1) * pageSize, at * pageSize);
  const relinking = moving && list.find((f) => idOf(f) === moving.id && f.state === "moved");
  const close = () => {
    moving?.from.focus();
    setMoving(null);
  };
  const projectName = (id: number | null) => nameOfProject(projects, id);
  return (
    <Section id="set-folders" title="Memory folders" help="Each machine's memory folder for one project, as its sync last found it.">
      <Panel className="mm-pop">
        {rows === null ? (
          !err && <p className="hint mm-pad">Loading…</p>
        ) : list.length === 0 ? (
          <div className="none">
            <b>No folders yet</b>
            <p className="hint">A folder shows here after the next session on this machine.</p>
          </div>
        ) : (
          <div className="mm-tbox">
            <table className="ptab mm-list mm-fixed" data-testid="settings-folders">
              <caption className="vh">Memory folders</caption>
              <colgroup>
                <col className="mm-p22" />
                <col className="mm-p16" />
                <col className="mm-p16" />
                <col className="mm-p22" />
                <col className="mm-p24" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Folder</th>
                  <th scope="col">Project</th>
                  <th scope="col">Include Global</th>
                  <th scope="col">Write to it</th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((f, i) => (
                  <FolderRow
                    key={idOf(f)}
                    f={f}
                    n={i}
                    machine={syncing.get(f.reporterKey)!}
                    projects={projects}
                    adminOff={adminOff}
                    choose={choose}
                    onRelink={(from) => setMoving({ id: idOf(f), to: f.relinkTo[0]?.folderId ?? "", project: f.projectId, from })}
                  />
                ))}
              </tbody>
            </table>
            <Pager id="set-folders-pager" page={at}pageSize={pageSize} total={list.length} onPage={setPage} onSize={(s) => (setPageSize(s), setPage(1))} />
          </div>
        )}
        <div className="pm-note">
          <p className="hint">Include Global writes your Global memories into this folder too. Pinned only writes just the memories you pinned, which keeps what the harness loads into each session small.</p>
        </div>
      </Panel>
      {failed}
      <p className="vh" role="status">
        {said}
      </p>
      {moving && relinking && (
        <Modal
          titleId="set-relink-t"
          title="Re-link a folder that moved"
          sub={`On ${syncing.get(relinking.reporterKey)}`}
          onClose={close}
          // Esc closes an open list first: the field loses and takes back the focus, which closes it.
          onEscape={() => {
            const el = document.activeElement;
            const list = el?.getAttribute("aria-controls");
            if (!(el instanceof HTMLElement) || !list || document.getElementById(list)?.hidden !== false) return false;
            el.blur();
            el.focus();
            return true;
          }}
          className="sm mm-pop"
          wrapClass="adminv"
        >
          <div className="sbody">
            <p>The sync no longer finds this folder where it was, so it deletes nothing and waits. Choose where it is now. Its memories stay as they are.</p>
            {relinking.relinkTo.length === 0 ? (
              <p>
                <b>No other folder of this machine is there yet.</b> Start a session in the folder&apos;s new place, and it shows here.
              </p>
            ) : (
              <>
                <div className="mm-gap">
                  <PickBox
                    id="set-rl"
                    label="The folder now"
                    placeholder="Search folders"
                    one="folder"
                    many="folders"
                    value={moving.to}
                    shown={folderWords(relinking, moving.to)}
                    items={relinking.relinkTo.map((o) => ({ value: o.folderId, name: folderWords(relinking, o.folderId) }))}
                    none={(x) => `No folder matches “${x}”.`}
                    onPick={(to) => setMoving({ ...moving, to })}
                  />
                </div>
                <div className="mm-gap">
                  <PickBox
                    id="set-rl-p"
                    label="Project"
                    placeholder="Search projects"
                    one="project"
                    many="projects"
                    value={String(moving.project ?? "")}
                    shown={projectName(moving.project)}
                    items={projects.map((p) => ({ value: String(p.id), name: p.name }))}
                    none={(x) => `No project matches “${x}”.`}
                    onPick={(v) => setMoving({ ...moving, project: Number(v) })}
                  />
                </div>
              </>
            )}
          </div>
          <div className="sfoot">
            <button type="button" className="btn pri" disabled={!relinking.relinkTo.some((o) => o.folderId === moving.to)} onClick={() => (close(), void relink(relinking, moving.to, moving.project))}>
              Re-link
            </button>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

/** A folder a moved one may be re-linked to, with its size in files. */
function folderWords(f: SyncFolder, folderId: string): string {
  const to = f.relinkTo.find((o) => o.folderId === folderId);
  return to ? `${to.label} (${fileCount(to.files)})` : "";
}

const Kv = ({ rows }: { rows: readonly (readonly [string, string])[] }) => (
  <dl className="kv">
    {rows.map(([k, v]) => (
      <div className="kvrow" key={k}>
        <dt>{k}</dt>
        <dd>{v}</dd>
      </div>
    ))}
  </dl>
);

const SYNC_WHEN = [
  ["When a session starts", "The machine syncs its folders before the agent begins. This is the sync you can count on."],
  ["When an agent asks", "An agent can ask for a sync during a session."],
  ["When a session ends", "The machine tries to sync, if there is time."],
  ["Never on its own", "Podium never starts a session just to sync, so a machine with no session does not sync."],
] as const;

const LIMITS = [
  ["Deletes", `More than ${SYNC_TRASHES_MAX} memories in one sync, or more than ${SYNC_TRASHES_DAY_MAX} in a day from one machine`],
  ["Files", `More than ${SYNC_LOCAL_CHANGES_MAX} files written or removed in one sync`],
  ["Secrets", "A file that matches a secret pattern is never uploaded"],
  ["Missing folder", "A folder that is gone or empty deletes nothing"],
  ["First sync", "Always a dry run you check in Import"],
] as const;

/** The two parts of the page that are not settings: how syncing happens, and the guards it has. */
function Fixed() {
  return (
    <>
      <Section id="set-when" title="When syncing happens" help="This is how sync works. It is not a setting.">
        <Panel>
          <div className="mm-pad">
            <Kv rows={SYNC_WHEN} />
          </div>
        </Panel>
      </Section>
      <Section id="set-guards" title="Safety limits" help="A sync that would go past one stops and asks you in Paused syncs.">
        <Panel>
          <div className="mm-pad">
            <Kv rows={LIMITS} />
          </div>
        </Panel>
      </Section>
    </>
  );
}
