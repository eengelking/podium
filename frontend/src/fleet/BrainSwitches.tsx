// The brain's switches on My reporters (#1395, SPEC 13.1 and 13.8, mockup/podium-my-reporters-brain.html): a Brain column in the table of the person's reporters, a Memories button on each row, and the window it opens.
// The mockup is the specification and its words are used as they are wherever they are true today. A tab or a row with nothing behind it says why in one sentence and draws no rows of its own. The Status tab is `BrainStatusTab` (#1693). The mode is `off` until the person turns it on, turning it off puts the mode back to Sync and the folder sync to Off (#1689),
// and the machine has the last word: a session does the lowest of the Admin's switch, the machine's own `brain` option and this mode. It is the person's own data; the Admin sees none of it.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { lowerBrainMode, MEMORY_MODE_LIMITS, type BrainMode } from "../../../plugin/core/protocol";
import { Panel, Section } from "./admin/Page";
import { raiseSaid } from "./memoriesView";
import { CancelButton } from "./components/CancelButton";
import { IconCheck, IconClock, IconOff, IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { harnessesOfReporter, harnessesToShow, OPENCODE_RESTART, OPENCODE_SETTINGS_FILE, OPTION_CMD } from "./pluginOptions";
import { FolderList, foldersNeedingYou, useEscape } from "./BrainFolders";
import { contactOf, copyEnds, dayOf, hasBrainState, StatusTab, tooOld, type BrainClock } from "./BrainStatusTab";
import { stampOf } from "./overviewModel";
import type { RefusedReporter } from "./peers";
import { syncApi, type BrainAccess, type BrainAccessLevel, type BrainReporter, type BrainSwitchesApi, type SyncApi, type SyncDirection, type SyncFolder } from "./respondApi";
import { ShowingAll } from "./admin/Pager";

const WORD: Record<BrainMode, string> = { off: "Off", sync: "Sync", memory: "Memory" };
type Chosen = Exclude<BrainMode, "off">;

/** The part of a session this window reads: its harness and the machine it runs on, to say how a machine's option is set. */
export type SessionHarness = { harness?: string | null; machine?: { id: string } | null };

/** The window's tabs, in the mockup's order. */
export type BrainTab = "set" | "status" | "fold" | "dirs" | "own" | "maint";
const TABS: readonly (readonly [BrainTab, string])[] = [
  ["set", "Settings"],
  ["status", "Status"],
  ["fold", "Folders"],
  ["dirs", "No git remote"],
  ["own", "Harness memory"],
  ["maint", "Maintainer"],
];

/** What the page holds for the brain: the read, the last failure to save, and the changes. */
export interface BrainState {
  data: BrainAccess | null;
  loadErr: string;
  err: string;
  said: string;
  /** Moves with each read a change or the stream asked for, and not with `refresh`: what the folders are read again on. */
  version: number;
  /** Reads again so that what only time changes (who is live, how long ago) stays true while a window is open (#1693). */
  refresh: () => Promise<void>;
  setMode: (r: BrainReporter, mode: Chosen) => Promise<void>;
  setOn: (r: BrainReporter, on: boolean) => Promise<void>;
  setAccess: (r: BrainReporter, access: BrainAccessLevel) => Promise<void>;
  setSyncDirection: (r: BrainReporter, direction: SyncDirection) => Promise<void>;
  /** Asks the machine to list its memory files once, or takes the ask back (#1411). */
  setImportAsk: (r: BrainReporter, ask: boolean) => Promise<void>;
  setAgent: (r: BrainReporter, project: { id: number; name: string }, allow: boolean) => Promise<void>;
}

const NEXT_SESSION = "It takes effect at its next session.";

const failWords = (e: unknown): string => (e instanceof Error && e.message ? e.message : "the server did not answer");

/** One read of the brain's switches, asked again when the stream's `brain` counter (`rev`) moves or the Admin turns the flag on or off, and the changes the page makes. The page asks on no timer (#1395); the Memories window does (#1693). */
export function useBrainAccess(api: BrainSwitchesApi | undefined, on: boolean, brainOn: boolean, rev: number): BrainState {
  const [data, setData] = useState<BrainAccess | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [err, setErr] = useState("");
  const [said, setSaid] = useState("");
  const [version, setVersion] = useState(0);
  /** Changes not yet saved: a read would take back what they show, so none is asked for until the last of them is saved, which reads again (#1617). */
  const saving = useRef(0);
  /** Settles once every change made so far is answered: the next one is sent only then, so two quick ones cannot reach the server the wrong way round (#1617). */
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  /** The reads asked for, and the newest one whose answer is shown or has been overtaken by a change. */
  const asked = useRef(0);
  const settled = useRef(0);

  const read = useCallback(async () => {
    if (!api) return;
    const n = ++asked.current;
    // An answer older than what is shown is dropped.
    const late = () => n <= settled.current || (settled.current = n, false);
    try {
      const got = await api.access();
      if (late()) return;
      setData(got);
      setLoadErr("");
    } catch (e) {
      if (!late()) setLoadErr(failWords(e));
    }
  }, [api]);
  const reload = useCallback(async () => {
    if (saving.current) return;
    await read();
    setVersion((v) => v + 1);
  }, [read]);
  const refresh = useCallback(async () => {
    if (!saving.current) await read();
  }, [read]);

  useEffect(() => {
    if (!on || !api) return;
    void reload();
  }, [on, api, brainOn, rev, reload]);

  /** Shows a change at once, saves it, and reads again so the page holds what the server holds. */
  // `card` is the lower-right card of a machine's switch, for the changes the board draws one for (#1683).
  const change = async (said: string, show: (r: BrainAccess) => BrainAccess, save: () => Promise<unknown>, card?: { r: BrainReporter; text: string }) => {
    if (!api) return;
    setErr("");
    setSaid(said);
    setData((d) => d && show(d));
    // A read that is out now would take the change back.
    settled.current = asked.current;
    saving.current++;
    const sent = queue.current.then(save);
    queue.current = sent.catch(() => {});
    try {
      await sent;
      if (card) raiseSaid({ id: `machine-${card.r.key}`, title: `${card.r.machine} updated`, text: card.text });
    } catch (e) {
      setErr(`Could not save the change: ${failWords(e)}. Nothing changed.`);
    } finally {
      saving.current--;
    }
    await reload();
  };
  /** The change, with what the sessions would do and whether the brain can write worked out from the new `on` and mode, not the old ones. */
  const derive = (r: BrainReporter, to: Partial<BrainReporter>): Partial<BrainReporter> => {
    const next = { ...r, ...to };
    const effective: BrainMode = !brainOn || !next.on || next.option === null ? "off" : lowerBrainMode(next.option, next.mode);
    return { ...to, effective, canWrite: effective !== "off" && next.access === "readwrite" };
  };
  const edit = (r: BrainReporter, to: Partial<BrainReporter>) => (d: BrainAccess) => ({ ...d, reporters: d.reporters.map((x) => (x.key === r.key ? { ...x, ...to } : x)) });

  return {
    data,
    loadErr,
    err,
    said,
    version,
    refresh,
    setMode: (r, mode) => change(`Mode on ${r.machine}: ${WORD[mode]}.`, edit(r, derive(r, { mode, on: true })), () => api!.setMode(r.key, mode), { r, text: `Mode: ${WORD[mode]}. ${NEXT_SESSION}` }),
    setOn: (r, to) =>
      change(`Brain on ${r.machine}: ${to ? "On" : "Off"}.`, edit(r, derive(r, to ? { on: to } : { on: to, mode: "sync", syncDirection: "off" })), () => api!.setOn(r.key, to), { r, text: to ? `Brain: on. ${NEXT_SESSION}` : "Its agents no longer use the brain, and its folders stop syncing." }),
    setAccess: (r, access) =>
      change(`Brain on ${r.machine}: ${access === "readwrite" ? "Read and write" : "Read"}.`, edit(r, derive(r, { access, on: true })), () => api!.setAccess(r.key, access, !r.on), { r, text: `Brain: ${access === "readwrite" ? "read and write" : "read"}. ${NEXT_SESSION}` }),
    setSyncDirection: (r, direction) =>
      change(direction === "off" ? "Its folders stop syncing. Files already there stay." : `Sync: ${direction === "pull" ? "pull" : "both ways"}.`, edit(r, { syncDirection: direction }), () => api!.setSyncDirection(r.key, direction), { r, text: direction === "off" ? "Its folders stop syncing. Files already there stay." : `Sync: ${direction === "pull" ? "pull" : "both ways"}. It starts at its next session.` }),
    setImportAsk: (r, ask) => change(ask ? `Asked ${r.machine} to list its memory files.` : `Took back the ask to list ${r.machine}'s memory files.`, edit(r, { importAsked: ask }), () => api!.importAsk(r.key, ask)),
    setAgent: (r, project, allow) =>
      change(
        `Agents on ${r.machine} may act as maintainer in ${project.name}: ${allow ? "On" : "Off"}.`,
        (d) => ({ ...d, agents: allow ? [...d.agents, { reporterKey: r.key, projectId: project.id }] : d.agents.filter((a) => !(a.reporterKey === r.key && a.projectId === project.id)) }),
        () => api!.setAgent(r.key, project.id, allow),
      ),
  };
}

/** Why the mode chosen is not what sessions do, or null when it is. */
export function whyNot(adminOn: boolean, r: BrainReporter): string | null {
  if (!r.on) return null;
  if (!adminOn) return "Your Admin has turned the brain off.";
  if (r.option === null) return "This machine has not said what it allows yet. Its reporter may be older than the brain.";
  if (r.option === "off") return "This machine has not allowed the brain. Only the machine can: set its brain option.";
  if (lowerBrainMode(r.option, r.mode) !== r.mode) return `This machine allows only ${WORD[r.option]}.`;
  return null;
}

/** What the person is told about one machine, as the mockup's `brainCell` has it: the word, a heading and a badged item for each thing worth knowing, each with where to go. */
interface CellItem {
  kind: "ok" | "off" | "serious" | "bad" | "soon";
  title: string;
  text?: ReactNode;
  go?: string;
  tab?: BrainTab;
  /** The folder whose row the tab marks and focuses. */
  target?: string;
}
type GoTo = (key: string, tab: BrainTab, opener: HTMLElement | null, target?: string) => void;

const HARNESS_WORD = { "claude-code": "Claude Code", opencode: "OpenCode" } as const;
const UPDATE_HOW = {
  "claude-code": "Run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins.",
  opencode: "Run opencode plugin update, then opencode service restart.",
} as const;
/** How the machine's reporter is updated (mockup, `updateHow`): for its harness, or for both when the server knows none. */
const updateHow = (harness: BrainReporter["harness"]): string => (harness ? UPDATE_HOW[harness] : `${UPDATE_HOW["claude-code"]} ${UPDATE_HOW.opencode}`);
const harnessWord = (harness: BrainReporter["harness"]): string => HARNESS_WORD[harness ?? "claude-code"];

/** A machine the server only knows by its refusals, shown as the refused reporter it is: nothing about it was ever accepted. */
export function refusedStandIn(x: RefusedReporter): BrainReporter {
  return { key: `refused:${x.source}`, machine: x.machineName ?? x.source, os: null, version: "", option: null, mode: "sync", on: false, access: "read", effective: "off", syncDirection: "off", importAsked: false, outbox: 0, canWrite: false, status: null, state: "silent", lastSeenAt: x.firstAt, refused: true, harness: null };
}

interface Facts {
  kind: CellItem["kind"];
  word: string;
  head: string;
  items: CellItem[];
}

/** What keeps a machine from using the brain at all, or null when nothing does (mockup, `brainCell`'s first branches). */
function blockedFacts(r: BrainReporter): Facts | null {
  if (r.refused)
    return {
      kind: "bad",
      word: "Refused",
      head: "Podium refuses this reporter",
      items: [
        { kind: "bad", title: "Needs a certificate", text: "It signs in with a token over plain HTTP. Podium refuses that from 1.8." },
        {
          kind: "serious",
          title: "Update, and install a reporter config",
          text: (
            <>
              {updateHow(r.harness)} Save a reporter config in <span className="mono">~/.podium/</span>, then start a new {harnessWord(r.harness)} session.
            </>
          ),
          go: "See how in Settings",
          tab: "set",
        },
      ],
    };
  if (r.option === null && tooOld(r.version))
    return {
      kind: "serious",
      word: "Needs update",
      head: `Reporter ${r.version} is older than the brain`,
      items: [{ kind: "serious", title: "Update to 1.8 or later", text: `${updateHow(r.harness)} It has a reporter config, so the rest keeps working.`, go: "See Settings", tab: "set" }],
    };
  return null;
}

/** The connection and what waits in the outbox. */
function contactItems(r: BrainReporter, mode: BrainMode, clock: BrainClock): CellItem[] {
  const items: CellItem[] = [];
  const contact = contactOf(r, clock.serverTime);
  const copy = mode === "memory" ? r.status?.copy : null;
  const status = { go: "See Status", tab: "status" as const };
  const gone = r.state === "restart" ? "Not since restart" : "Offline";
  if (contact === "offline") items.push({ kind: "serious", title: copy ? `Offline copy, ${dayOf(copy.at)}` : gone, text: copy ? "It expires after 3 days without contact." : "No memories until the machine reconnects.", ...status });
  else if (contact === "expired") items.push({ kind: "bad", title: copy ? `Offline copy expired ${dayOf(copyEnds(copy.at))}` : gone, text: "No memories until the machine reconnects.", ...status });
  else if (clock.indexing) items.push({ kind: "soon", title: copy ? `Offline copy, ${dayOf(copy.at)}` : "Search is back shortly", text: "Podium is rebuilding its search index.", ...status });
  if (r.outbox) items.push({ kind: "soon", title: `${r.outbox.toLocaleString("en-US")} waiting to be sent`, go: "See what is waiting", tab: "status" });
  return items;
}

/** The memory folders that need the person (mockup, `folderNeeds`): only where folders sync and the machine can be heard. */
function folderItems(r: BrainReporter, mode: BrainMode, clock: BrainClock): CellItem[] {
  const contact = contactOf(r, clock.serverTime);
  if (!r.folders || mode !== "sync" || r.syncDirection === "off" || contact === "offline" || contact === "expired") return [];
  const { moved, first, noproject } = r.folders;
  const items: CellItem[] = [];
  const add = (ids: string[], kind: CellItem["kind"], title: string, go: string) => ids.length && items.push({ kind, title, go, tab: "fold", target: ids[0] });
  add(moved, "bad", `${moved.length} ${moved.length === 1 ? "folder" : "folders"} moved`, "Re-link in Folders");
  add(first, "soon", `${first.length} first ${first.length === 1 ? "sync waits" : "syncs wait"}`, "Open it in Folders");
  add(noproject, "off", `${noproject.length} ${noproject.length === 1 ? "folder has" : "folders have"} no project`, "Name its project in Folders");
  return items;
}

export function brainFacts(r: BrainReporter, adminOn: boolean, clock?: BrainClock): Facts {
  const blocked = blockedFacts(r);
  if (blocked) return blocked;
  // After a server restart the machine has not said again what it allows: while its last status is kept, the person's own choice says which mode it is, as the Status tab has it.
  const chosen = r.on ? r.mode : "off";
  const e = !adminOn ? "off" : r.option === null ? chosen : r.effective;
  const items: CellItem[] = [];
  let head = "Off";
  if (!adminOn) items.push({ kind: "serious", title: "Turned off by your Admin", text: "Agents on this machine have no memory tools." });
  else if (r.option === null && !r.status) {
    // A state the mockup does not draw: a current reporter that has not reported since the server started.
    return {
      kind: "serious",
      word: "Not said",
      head: "This machine has not said what it allows",
      items: [{ kind: "serious", title: "Not said", text: "Its reporter may be older than the brain, which needs 1.8 or later. It says so with its next report if it is current.", go: "See Settings", tab: "set" }],
    };
  } else if (r.option === "off") items.push({ kind: "serious", title: "Not allowed on this machine", text: "", go: "See how in Settings", tab: "set" });
  else if (e !== "off") {
    head = `${WORD[e]} mode, ${r.access === "readwrite" ? "read and write" : "read only"}`;
    if (r.on && r.mode === "memory" && e === "sync") items.push({ kind: "serious", title: "Memory not allowed there", text: "It runs in Sync until then.", go: "See Harness memory", tab: "own" });
    // No folder syncs until the machine has said what it allows.
    if (clock) items.push(...contactItems(r, e, clock), ...(r.option === null ? [] : folderItems(r, e, clock)));
    // An idle machine says so, in the reporters table's word.
    if (!items.length) items.push({ kind: "ok", title: r.state === "idle" ? "Idle" : "Live", text: "Nothing needs you." });
  }
  return { kind: e === "off" ? "off" : "ok", word: WORD[e], head, items };
}

const Mark = ({ kind }: { kind: CellItem["kind"] }) => (kind === "ok" ? <IconCheck /> : kind === "off" ? <IconOff /> : kind === "soon" ? <IconClock /> : kind === "bad" ? <IconX /> : <IconWarn />);

/** A cell that is one word with a note (mockup, `popCell`): the word opens a heading and an item for each thing, and an item with somewhere to go is a button. */
export function PopCell({ what, machine, reporterKey, facts, onGo, testid }: { what: "Brain" | "Messaging"; machine: string; reporterKey: string; facts: Facts; onGo?: GoTo; testid?: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const word = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  // Place the box under the word (above it when there is no room), kept inside the window, as every note is.
  useLayoutEffect(() => {
    if (!open || !word.current || !box.current) return setPos(null);
    const t = word.current.getBoundingClientRect();
    const b = box.current.getBoundingClientRect();
    const below = t.bottom + 6;
    setPos({ top: below + b.height > window.innerHeight - 8 && t.top - 6 - b.height >= 8 ? t.top - 6 - b.height : below, left: Math.max(8, Math.min(t.left, window.innerWidth - b.width - 8)) });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        word.current?.focus();
      }
    };
    const away = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(`[data-pop="${CSS.escape(id)}"]`)) setOpen(false);
    };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", away);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("mousedown", away);
    };
  }, [open, id]);

  return (
    <span className={`badge ${facts.kind} mm-popwrap`} data-testid={testid} data-machine={machine}>
      <Mark kind={facts.kind} />
      <span className="tip mm-pop" data-pop={id}>
        <button
          ref={word}
          type="button"
          className="tt mm-word"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={id}
          aria-label={`${what} on ${machine}: ${facts.word}`}
          onClick={() => setOpen((o) => !o)}
        >
          {facts.word}
        </button>
        <span ref={box} id={id} role="dialog" aria-label={`${what} on ${machine}`} className="tipbox" hidden={!open} style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden" }}>
          <b className="mm-thead">{facts.head}</b>
          {facts.items.map((i) => {
            const inner = (
              <>
                <span className={`badge ${i.kind}`}>
                  <Mark kind={i.kind} />
                  {i.title}
                </span>
                {i.text ? <span className="mm-ttext">{i.text}</span> : null}
                {i.go ? <span className="mm-tgo">{i.go}</span> : null}
              </>
            );
            return i.go && i.tab && onGo ? (
              <button key={i.title} type="button" className="mm-titem" onClick={() => (setOpen(false), onGo(reporterKey, i.tab!, word.current, i.target))}>
                {inner}
              </button>
            ) : (
              <span key={i.title} className="mm-titem">
                {inner}
              </span>
            );
          })}
        </span>
      </span>
    </span>
  );
}

/** The Brain cell of a row (mockup, `brainCell`): the mode its sessions really run, as a word that opens a note when there is something to tell, and where to go for each thing. */
export function BrainCell({ r, adminOn, clock, onGo }: { r: BrainReporter | undefined; adminOn: boolean; clock?: BrainClock; onGo?: GoTo }) {
  if (!r) return <span className="muted">…</span>;
  const f = brainFacts(r, adminOn, clock);
  if (!f.items.length)
    return (
      <span className={`badge ${f.kind}`} data-testid="brain-cell" data-machine={r.machine}>
        <Mark kind={f.kind} />
        {f.word}
      </span>
    );
  return <PopCell what="Brain" machine={r.machine} reporterKey={r.key} facts={f} onGo={onGo} testid="brain-cell" />;
}

/** The Memories button of a row. */
export function MemoriesButton({ machine, onOpen }: { machine: string; onOpen: (el: HTMLButtonElement) => void }) {
  return (
    <button type="button" className="btn sm" aria-haspopup="dialog" aria-label={`Memories on ${machine}`} data-testid="brain-open" onClick={(e) => onOpen(e.currentTarget)}>
      Memories
    </button>
  );
}

const Warn = ({ children }: { children: ReactNode }) => (
  <div className="warnbar" role="status">
    <IconWarn className="wicon" />
    <div className="tx">{children}</div>
  </div>
);

/** Said once at the top of the page while the Admin has the brain off for the server (mockup, "adminoff"). */
export function BrainAdminOff({ data }: { data: BrainAccess | null }) {
  if (!data || data.on || data.reporters.length === 0) return null;
  return (
    <Panel>
      <div data-testid="brain-admin-off">
        <Warn>
          <b>Your Admin has turned the brain off for this server.</b> No agent can save or find memories, and no folder syncs. Your choices and memories are kept.
        </Warn>
      </div>
    </Panel>
  );
}

/** Said once at the top of the page while the search index is being built (mockup, "index"). */
export function BrainIndexing({ data }: { data: BrainAccess | null }) {
  if (!data?.indexing || data.reporters.length === 0) return null;
  return (
    <Panel>
      <div data-testid="brain-indexing">
        <Warn>
          <b>The brain is being re-indexed.</b> Search is back shortly. Your settings can still be changed.
        </Warn>
      </div>
    </Panel>
  );
}

/** Said once, while no machine uses the brain (mockup, `offIntro`). */
export function BrainIntro({ data }: { data: BrainAccess | null }) {
  if (!data || !data.on || data.reporters.length === 0) return null;
  if (!data.reporters.every((r) => !r.on) || !data.reporters.some((r) => r.option !== "off")) return null;
  return (
    <Panel>
      <div className="mm-pad mm-intro" data-testid="brain-intro">
        <h2>The brain is off on all your machines</h2>
        <p>Turn it on for one machine with its Memories button. Its agents can then find memories (Read), or find and save them (Read and write). Nothing is shared with anyone until you share it. The machine's own brain option must allow it too.</p>
      </div>
    </Panel>
  );
}

/** The table of the person's reporters when orchestrator messaging is off, so there is no Messaging table to hold the Brain column (mockup, `reportersTable`). */
export function BrainReporters({
  state,
  adminOn,
  onOpen,
  onGo,
}: {
  state: BrainState;
  adminOn: boolean;
  onOpen: (key: string, el: HTMLElement) => void;
  onGo: GoTo;
}) {
  const { data, loadErr } = state;
  // A refused machine has its own row, in the table of refused ones.
  const reporters = data?.reporters.filter((r) => !r.refused) ?? [];
  return (
    <Section id="pm-brain-h" title="Your reporters" help="Every machine that reports with your name and token. Memories sets what each may do with the brain.">
      <Panel>
        {!data && loadErr && (
          <div className="errbox" role="alert">
            Could not load the brain's switches: {loadErr}. It tries again by itself every few seconds.
          </div>
        )}
        {!data && !loadErr && <div className="hint">Loading…</div>}
        {data && data.reporters.length === 0 && <p className="hint">A machine shows here once it reports with your name.</p>}
        {reporters.length > 0 && (
          <div className="mm-tbox">
            <div className="tw2">
              <table className="ptab mm-list mm-namefirst" aria-label="The brain on your reporters" data-testid="brain-table">
                <thead>
                  <tr>
                    <th scope="col">Machine</th>
                    <th scope="col">System</th>
                    <th scope="col">Brain</th>
                    <th scope="col">
                      <span className="vh">Memories</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {reporters.map((r) => (
                    <tr key={r.key}>
                      <td className="name">
                        <span className="pm-name strong" title={r.key}>
                          {r.machine}
                        </span>
                      </td>
                      <td className="mm-c" data-l="System">
                        {r.os ?? "Unknown"}
                      </td>
                      <td className="mm-c mm-br" data-l="Brain">
                        <BrainCell r={r} adminOn={adminOn} clock={data!} onGo={onGo} />
                      </td>
                      <td className="n">
                        <MemoriesButton machine={r.machine} onOpen={(el) => onOpen(r.key, el)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ShowingAll count={reporters.length} />
          </div>
        )}
      </Panel>
    </Section>
  );
}

/** A group of buttons where one is pressed (mockup, `seg`). */
export function Seg<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly { id: T; label: string; off?: boolean }[];
  value: T | "";
  /** Told the choice and the button pressed, so a caller that asks first can give it the focus back. */
  onChange: (v: T, el: HTMLButtonElement) => void;
  disabled?: boolean;
}) {
  return (
    <span className="seg mm-segw" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} disabled={disabled || o.off} onClick={(e) => value !== o.id && onChange(o.id, e.currentTarget)}>
          {o.label}
        </button>
      ))}
    </span>
  );
}

const SwitchRow = ({ name, text, children, why }: { name: string; text: string; children: ReactNode; why?: string }) => (
  <div className="srow">
    <div className="setname">
      <b>{name}</b>
      <p className="hint ink2">{text}</p>
    </div>
    <div>
      {children}
      {why ? <span className="hint mm-dd">{why}</span> : null}
    </div>
  </div>
);

/** How the machine's own option is set, for the harnesses it runs (mockup, `optionHow`). The command is in mono. */
function optionHow(want: string, harnesses: readonly string[]): ReactNode {
  return harnesses.map((h) =>
    h === "claude-code" ? (
      <span key={h}>
        In Claude Code there, run <span className="mono">{OPTION_CMD}</span> and set brain to {want}.{" "}
      </span>
    ) : (
      <span key={h}>
        In OpenCode there, add <span className="mono">PODIUM_BRAIN={want}</span> to <span className="mono">{OPENCODE_SETTINGS_FILE}</span>, then run <span className="mono">{OPENCODE_RESTART}</span>
        .{" "}
      </span>
    ),
  );
}

/** What a session there has to know first: why it cannot use the brain, why it uses less than was chosen, or why what it uses is not live (mockup, `alerts`). */
function Alerts({ r, adminOn, how, clock }: { r: BrainReporter; adminOn: boolean; how: (want: string) => ReactNode; clock: BrainClock }) {
  if (r.refused)
    return (
      <Warn>
        <b>Podium refuses this reporter.</b> Nothing accepted since {stampOf(r.lastSeenAt)}. It signs in with a token over plain HTTP, refused from 1.8, so this machine shows no sessions, sends no messages and cannot use the brain.
      </Warn>
    );
  if (r.option === null && tooOld(r.version))
    return (
      <Warn>
        <b>This machine's reporter, {r.version}, is older than the brain.</b> It needs 1.8 or later; everything else it does keeps working. {updateHow(r.harness)}
      </Warn>
    );
  if (!adminOn)
    return (
      <Warn>
        <b>Your Admin has turned the brain off.</b> Nothing is deleted, and your choices are kept.
      </Warn>
    );
  if (r.option === "off")
    return (
      <Warn>
        <b>This machine has not allowed the brain.</b> Only the machine can allow it: a browser cannot. {how("sync or memory")}
      </Warn>
    );
  if (r.option === null && !r.status)
    return (
      <Warn>
        <b>This machine has not said what it allows yet.</b> Its reporter may be older than the brain, which needs 1.8 or later. If it is current, it says so with its next report.
      </Warn>
    );
  const onlySync = r.option === "sync" && r.mode === "memory" && r.on;
  const contact = hasBrainState(r, adminOn) ? contactWords(r, clock) : null;
  return (
    <>
      {onlySync && (
        <Warn>
          <b>Sessions there do Sync.</b> You chose Memory, and this machine allows only Sync. {how("memory")}
        </Warn>
      )}
      {contact && <Warn>{contact}</Warn>}
    </>
  );
}

/** Why what a machine's sessions use is not live, or null when it is (mockup, `alerts`). */
function contactWords(r: BrainReporter, clock: BrainClock): ReactNode {
  const contact = contactOf(r, clock.serverTime);
  const mem = r.option === null ? r.mode === "memory" : r.effective === "memory";
  const copy = mem ? r.status?.copy : null;
  if (contact === "offline")
    return (
      <>
        <b>Not heard from since {stampOf(r.lastSeenAt)}.</b>{" "}
        {copy ? `If it cannot reach Podium, its sessions use the offline copy of that time, until ${stampOf(copyEnds(copy.at))}.` : "Agents there cannot reach memories. Nothing is lost: the next sync compares both sides."}
      </>
    );
  if (contact === "expired")
    return copy ? (
      <>
        <b>The offline copy expired on {dayOf(copyEnds(copy.at))}.</b> Sessions on this machine have no memories until it reaches Podium again.
      </>
    ) : (
      <>
        <b>Not heard from since {dayOf(r.lastSeenAt)}.</b> Agents there cannot reach memories.
      </>
    );
  return clock.indexing ? (
    <>
      <b>The brain is being re-indexed.</b> Search is back shortly. Your settings can still be changed.
    </>
  ) : null;
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="mm-what">{children}</p>;

/**
 * What Memory mode does, said only where it is true (#1430, #1431): Claude Code and OpenCode both load the summaries at a session's start, search each prompt, keep the search text for the person and keep a dated copy for outages. A machine
 * whose harness is not known yet says only that the brain is the harness's memory. The numbers are the ones the reporter uses (`MEMORY_MODE_LIMITS`).
 */
export function memoryModeWords(harnesses: readonly string[]): string {
  const base = "The brain is the harness's memory.";
  if (harnesses.length === 0) return base;
  const { loadChars, matches, queryDays } = MEMORY_MODE_LIMITS;
  return `${base} Names and descriptions load when a session starts, up to about ${Math.round(loadChars / 1000)} KB. Every prompt is searched and up to ${matches} matches attached; the search text is kept ${queryDays} days, for you only. A dated copy covers outages.`;
}

/** What turning the sync of memory folders on says first (mockup, `SWITCH_WORDS`): what is written, that the harness may load it into every session, and what waits for the person. */
export const SYNC_ASK: Record<Exclude<SyncDirection, "off">, readonly [string, string]> = {
  pull: [
    "Sync {m}'s memory folders from the brain?",
    "The machine writes your memories into its memory folders, where the harness may load them into every session. It never uploads a file. The first sync of each folder waits for you in Import.",
  ],
  both: [
    "Sync {m}'s memory folders both ways?",
    "The machine also uploads its folders' own changes and deletes, which count as your agents' changes. The first sync of each folder waits for you in Import, and a sync that would delete a lot stops in Paused syncs.",
  ],
};

function SettingsTab({
  r,
  adminOn,
  state,
  harnesses,
  ask,
  setAsk,
  go,
}: {
  r: BrainReporter;
  adminOn: boolean;
  state: BrainState;
  harnesses: readonly string[];
  ask: SyncDirection | null;
  setAsk: (to: SyncDirection | null) => void;
  go: (tab: BrainTab) => void;
}) {
  const locked = !adminOn || r.option === "off" || !!r.refused || (r.option === null && tooOld(r.version));
  const brainText = !r.on
    ? "Agents there have no memory tools. The harness keeps its own memory, and no file is read or written."
    : r.access === "read"
      ? "Agents search and open your memories and the project's. They cannot save, vote or ask for a change."
      : "Agents search, open and save your memories, vote and flag, and ask maintainers to change project memories.";
  const modeText = !r.on ? "Sync or Memory, once Brain is on." : r.mode === "memory" ? memoryModeWords(harnesses) : "Agents ask for memories with a tool. The harness keeps its own memory.";
  const modeWhy = locked ? "" : !r.on ? "Turn Brain on first." : r.option === "sync" ? "Memory is not allowed there." : "";
  const mem = r.on && r.mode === "memory";
  const noFolders = harnesses.length > 0 && !harnesses.includes("claude-code");
  const dir: SyncDirection = !r.on || mem ? "off" : r.syncDirection;
  const dirText =
    dir === "off"
      ? "No memory file is read or written."
      : dir === "pull"
        ? "Memories are written into the memory folders, where the harness may load them into every session. Nothing is uploaded."
        : "Memories are written into the memory folders, and the folders' own changes and deletes are uploaded.";
  const dirWhy = locked || !r.on ? "" : mem ? "Memory mode does not sync." : noFolders ? "OpenCode has no memory folder." : "";
  const chooseDir = (to: SyncDirection) => (to === "off" ? (setAsk(null), void state.setSyncDirection(r, to)) : setAsk(to));
  const asked = ask === null || ask === "off" ? null : SYNC_ASK[ask];
  const session = harnessWord(r.harness);
  return (
    <>
      {/* A revoked machine: what connects it again comes before the switches, which wait for it. */}
      {r.refused && (
        <div className="callout mm-ask" data-testid="reconnect">
          <IconWarn className="wicon" />
          <div>
            <h3>To connect this machine again</h3>
            <ol>
              <li>
                <b>Update podium-reporter there.</b> {updateHow(r.harness)}
              </li>
              <li>
                <b>Install a reporter config.</b> Save the file in <span className="mono">~/.podium/</span> on that machine and make it readable by you only (<span className="mono">chmod 600</span>). Copy the file your other machines use, or ask
                an Admin for a new one. Admin &gt; People &gt; Reissue config stops the old file on every machine that has it, so each then needs the new one.
              </li>
              <li>
                <b>Start a new {session} session there.</b> A session already running does not pick the file up. podium-reporter needs Node.js on the machine's PATH.
              </li>
            </ol>
          </div>
        </div>
      )}
      <div className="pm-defs">
        <SwitchRow name="Brain" text={brainText}>
          <Seg
            label={`Brain on ${r.machine}`}
            options={[
              { id: "off", label: "Off" },
              { id: "read", label: "Read" },
              { id: "readwrite", label: "Read and write" },
            ]}
            value={r.on ? r.access : "off"}
            disabled={locked}
            onChange={(v) => void (v === "off" ? state.setOn(r, false) : state.setAccess(r, v))}
          />
        </SwitchRow>
        <SwitchRow name="Mode" text={modeText} why={modeWhy}>
          <Seg
            label={`Mode on ${r.machine}`}
            options={[
              { id: "sync", label: "Sync" },
              { id: "memory", label: "Memory", off: r.option === "sync" },
            ]}
            value={r.refused || (r.option === null && tooOld(r.version)) ? "" : r.mode}
            disabled={locked || !r.on}
            onChange={(v) => void state.setMode(r, v)}
          />
        </SwitchRow>
        <SwitchRow name="Sync its memory folders" text={dirText} why={dirWhy}>
          <Seg
            label={`Sync its memory folders, on ${r.machine}`}
            options={[
              { id: "off", label: "Off" },
              { id: "pull", label: "Pull", off: noFolders },
              { id: "both", label: "Both ways", off: noFolders },
            ]}
            value={dir}
            disabled={locked || !r.on || mem}
            onChange={chooseDir}
          />
        </SwitchRow>
        {asked && (
          <div className="callout mm-ask" role="group" aria-labelledby="sync-ask-t" data-testid="sync-ask">
            <IconWarn className="wicon" />
            <div>
              <h3 id="sync-ask-t">{asked[0].replace("{m}", r.machine)}</h3>
              <p>{asked[1]}</p>
              <p className="row2">
                <button
                  type="button"
                  className="btn pri"
                  onClick={() => {
                    const to = ask!;
                    setAsk(null);
                    void state.setSyncDirection(r, to);
                  }}
                >
                  Turn it on
                </button>
                <CancelButton onClick={() => setAsk(null)} />
              </p>
            </div>
          </div>
        )}
      </div>
      {locked || !r.on || r.mode !== "memory" || (harnesses.length > 0 && !harnesses.includes("claude-code")) ? null : (
        <div className="callout mm-ask" data-testid="memory-left-to-do">
          <IconWarn className="wicon" />
          <div>
            <h3>Left to do for memory mode</h3>
            <p>Turn the harness's own memory off on the machine. {r.importAsked ? "You asked it to list its memory files, which show in My memories > Import after its next session." : "Bring its memory files in once, if you want them."}</p>
            <p className="row2">
              <button type="button" className="btn" onClick={() => go("own")}>
                Open Harness memory
              </button>
            </p>
          </div>
        </div>
      )}
      {locked || !r.on ? null : <p className="hint">Agents see your memories of the project being worked on, your Global memories, and the project's memories if you are a member.</p>}
      <p className="hint">A session does the lower of these switches and the machine's own brain option.</p>
    </>
  );
}

/** Why no folder syncs on this machine, in the sentence the Folders tab says, or null when they do. */
function noFolderSync(r: BrainReporter, adminOn: boolean, harnesses: readonly string[]): string | null {
  if (r.refused) return "Nothing syncs: Podium refuses this reporter, and it has never had the brain.";
  if (r.option === null && tooOld(r.version)) return "No folder syncs until this reporter is updated.";
  if (r.option === null) return "No folder syncs until this machine's reporter has said what it allows.";
  if (harnesses.length > 0 && !harnesses.includes("claude-code")) return "OpenCode has no memory folder, so there is nothing to sync on this machine.";
  if (!adminOn) return "No folder syncs while the brain is turned off for this server.";
  if (r.option === "off") return "No folder syncs until this machine allows the brain.";
  if (!r.on) return "Brain is off on this machine, so no folder syncs.";
  if (r.mode === "memory") return "Memory mode does not sync folders.";
  if (r.syncDirection === "off") return "Sync its memory folders is Off on the Settings tab, so no memory file is read or written.";
  return null;
}

function FoldersTab({ r, adminOn, harnesses, api, rev, escape, onRows, target, shownMark }: { r: BrainReporter; adminOn: boolean; harnesses: readonly string[]; api: SyncApi; rev: unknown; escape: { current: (() => boolean) | null }; onRows: (rows: SyncFolder[]) => void; target?: string; shownMark: { current: boolean } }) {
  const why = noFolderSync(r, adminOn, harnesses);
  if (why) return <Nothing>{why}</Nothing>;
  return <FolderList r={r} api={api} rev={rev} escape={escape} onRows={onRows} target={target} shownMark={shownMark} />;
}

function DirsTab({ r }: { r: BrainReporter }) {
  if (r.refused) return <Nothing>No directory is listed: this machine has never had the brain, and Podium refuses its reporter.</Nothing>;
  if (r.option === null && tooOld(r.version)) return <Nothing>No directory needs a project until this reporter is updated.</Nothing>;
  return (
    <>
      <p className="mm-what mm-gap0">
        A directory with no git remote has no project, so agents working there get only your Global memories. Name its project here to give them that project's memories too.
      </p>
      <p className="hint">Its directories are named under Directories with no git remote, further down this page.</p>
    </>
  );
}

/** The one-time import of a machine's memory files in memory mode (#1411, SPEC 13.12): offered, asked first, and then waiting for the machine's next session. Nothing is uploaded before the person approves the list in Import. */
function ImportOffer({ r, harnesses, state }: { r: BrainReporter; harnesses: readonly string[]; state: BrainState }) {
  const [dismissed, setDismissed] = useState(false);
  const [asking, setAsking] = useState(false);
  if (harnesses.length > 0 && !harnesses.includes("claude-code")) return <p className="mm-what">OpenCode has no memory files, so there is nothing on this machine to bring in.</p>;
  if (r.importAsked)
    return (
      <div className="callout mm-ask" data-testid="import-asked">
        <IconWarn className="wicon" />
        <div>
          <h3>The machine will list its memory files</h3>
          <p>It does that at its next session. The list shows in My memories &gt; Import, with each file's secret check, and nothing becomes a memory until you approve it. The files stay where they are.</p>
          <p className="row2">
            <button type="button" className="btn" onClick={() => void state.setImportAsk(r, false)}>
              Take the ask back
            </button>
          </p>
        </div>
      </div>
    );
  if (dismissed) return <p className="hint">Skipped. You can bring this machine's memory files in later from here.</p>;
  const can = r.access === "readwrite";
  return (
    <div className="callout mm-ask" role="group" aria-labelledby="import-t" data-testid="import-offer">
      <IconWarn className="wicon" />
      <div>
        <h3 id="import-t">{asking ? `Import ${r.machine}'s memory files once?` : "Bring this machine's memory files into the brain?"}</h3>
        <p>
          {asking
            ? "The machine reads its memory files at its next session and lists them in My memories > Import, with each file's secret check. Nothing becomes a memory until you approve it. Nothing is written to the machine."
            : "Once, upload only. You check the list in My memories > Import first, and nothing goes up until you approve. The files stay where they are."}
        </p>
        {!can && <p>Needs Brain: Read and write.</p>}
        <p className="row2">
          {asking ? (
            <>
              <button
                type="button"
                className="btn pri"
                onClick={() => {
                  setAsking(false);
                  void state.setImportAsk(r, true);
                }}
              >
                List the files
              </button>
              <CancelButton onClick={() => setAsking(false)} />
            </>
          ) : (
            <>
              <button type="button" className="btn pri" disabled={!can} aria-haspopup="dialog" onClick={() => setAsking(true)}>
                Import once…
              </button>
              <button type="button" className="btn" onClick={() => setDismissed(true)}>
                Not now
              </button>
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function OwnTab({ r, adminOn, harnesses, state }: { r: BrainReporter; adminOn: boolean; harnesses: readonly string[]; state: BrainState }) {
  if (r.refused) return <Nothing>This machine has never used memory mode, so its harness keeps its own memory. No import can be asked for while Podium refuses its reporter.</Nothing>;
  if (adminOn && r.on && r.mode === "memory" && r.option === "memory")
    return (
      <>
        <ImportOffer r={r} harnesses={harnesses} state={state} />
        <Nothing>Turn the harness's own memory off so there is one memory, not two. You do that on the machine. What the reporter sees of it is shown here once memory mode runs.</Nothing>
      </>
    );
  return <Nothing>Only memory mode replaces the harness's own memory, and sessions on this machine do not use it.</Nothing>;
}

function MaintainerTab({ r, adminOn, state }: { r: BrainReporter; adminOn: boolean; state: BrainState }) {
  const data = state.data;
  if (!data) return null;
  if (data.projects.length === 0) return <Nothing>You are not a maintainer of any project, so there is nothing to allow.</Nothing>;
  const old = r.option === null && tooOld(r.version);
  const ro = !adminOn || !r.canWrite || !!r.refused || old;
  const needs = r.refused
    ? "Needs reporter 1.8 or later and a reporter config."
    : old
      ? "Needs reporter 1.8 or later."
      : !adminOn
        ? "Your Admin has turned the brain off."
        : r.option === null
          ? "Needs a reporter that has said what it allows."
          : "Needs Brain: Read and write on this machine.";
  return (
    <>
      <h3 className="mm-h3 mm-pad0">Agent may act as maintainer</h3>
      <p className="mm-what mm-gap0">
        Off by default. Where on, agents on this machine change that project's memories at once and decide other people's requests, never one from your own sessions. Each act is logged with the agent
        and you.
      </p>
      {ro && (
        <p className="mm-warnline">
          <IconWarn />
          {needs} What you chose here is kept.
        </p>
      )}
      <div className="pm-defs">
        {data.projects.map((p) => {
          const allowed = data.agents.some((a) => a.reporterKey === r.key && a.projectId === p.id);
          return (
            <div className="srow" key={p.id}>
              <div className="setname">
                <b>{p.name}</b>
              </div>
              <span className="sw">
                <button
                  type="button"
                  role="switch"
                  aria-checked={allowed}
                  aria-label={`Agent may act as maintainer of ${p.name} on ${r.machine}`}
                  disabled={ro}
                  onClick={() => void state.setAgent(r, p, !allowed)}
                />
                <span>{allowed ? "On" : "Off"}</span>
              </span>
            </div>
          );
        })}
      </div>
      {data.others.length > 0 && <p className="hint">You are not a maintainer of {data.others.join(", ")}, so there is nothing to allow there.</p>}
    </>
  );
}

/** How often the open window asks again, so who is live and how long ago stay true: the server says nothing when a reporter goes quiet. */
const WINDOW_MS = 10_000;

/** The window one reporter's Memories button opens (mockup, `memModal`): the six tabs, always all there, the saved line and Close. */
export function MemoriesDialog({
  reporterKey,
  state,
  adminOn,
  sessions,
  opener,
  tab: first = "set",
  target,
  sync = syncApi,
  refused = [],
  onClose,
}: {
  reporterKey: string;
  state: BrainState;
  adminOn: boolean;
  sessions: ReadonlyArray<SessionHarness>;
  opener: HTMLElement | null;
  tab?: BrainTab;
  /** The folder whose row the Folders tab marks and focuses, from the Brain cell. */
  target?: string;
  /** The folders, the first syncs and the conflicts (#1411). */
  sync?: SyncApi;
  /** The machines Podium refuses: one it has no accepted report from has a window all the same. */
  refused?: readonly RefusedReporter[];
  onClose: () => void;
}) {
  const [tab, setTab] = useState<BrainTab>(first);
  /** Whether the folder the Brain cell named has had the focus: once, however often the person comes back to the tab. */
  const shownMark = useRef(false);
  /** Where the Folders tab keeps its own answer to Esc (a question it asked), which the window asks after its own. */
  const escape = useEscape();
  /** The sync direction waiting for the person's yes (#1411): Esc answers the question before it closes the window. */
  const [ask, setAsk] = useState<SyncDirection | null>(null);
  const closed = useRef(onClose);
  closed.current = onClose;
  const only = state.data ? refused.find((x) => `refused:${x.source}` === reporterKey) : undefined;
  const r = only ? refusedStandIn(only) : state.data?.reporters.find((x) => x.key === reporterKey);
  /** How many of this machine's folders wait for the person: the count on the Folders tab, kept by the list when it is open. */
  const [needing, setNeeding] = useState(0);
  const countRows = useCallback((rows: SyncFolder[]) => setNeeding(foldersNeedingYou(rows)), []);
  const counted = r !== undefined && noFolderSync(r, adminOn, harnessesOfReporter(r, sessions)) === null;
  useEffect(() => {
    if (!counted) return setNeeding(0);
    let live = true;
    sync.folders().then(
      (out) => live && countRows(out.folders.filter((f) => f.reporterKey === reporterKey)),
      () => live && setNeeding(0),
    );
    return () => {
      live = false;
    };
  }, [counted, sync, reporterKey, state.version, countRows]);
  const { refresh } = state;
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden") void refresh();
    }, WINDOW_MS);
    return () => clearInterval(t);
  }, [refresh]);
  // Closed only when a read has answered without the machine: the button can be pressed before the first read is back, and the window then waits for it.
  const gone = state.data !== null && !r;
  useEffect(() => {
    if (gone) closed.current();
  }, [gone]);
  if (!r) return null;
  const clock = state.data!;
  const waiting = hasBrainState(r, adminOn) ? r.outbox : 0;
  const known = harnessesOfReporter(r, sessions);
  const harnesses = harnessesToShow(known);
  const how = (want: string) => optionHow(want, harnesses);
  const close = () => {
    onClose();
    opener?.focus();
  };
  const move = (to: BrainTab) => {
    setTab(to);
    document.getElementById(`brain-tab-${to}`)?.focus();
  };
  return (
    <Modal
      titleId="brainDlgTitle"
      title={`Memories on ${r.machine}`}
      sub={only ? undefined : [r.os, harnesses.map((h) => HARNESS_WORD[h]).join(" and ")].filter(Boolean).join(", ")}
      onClose={close}
      onEscape={() => {
        if (ask !== null) {
          setAsk(null);
          return true;
        }
        return escape.current?.() ?? false;
      }}
      className="sm mm-rm"
      wrapClass="adminv"
    >
      <div className="tabs" role="tablist" aria-label={`Memories on ${r.machine}`}>
        {TABS.map(([id, name], i) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`brain-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="brain-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
              if (step) {
                e.preventDefault();
                move(TABS[(i + step + TABS.length) % TABS.length]![0]);
              }
            }}
          >
            {name}
            {id === "status" && waiting > 0 && <span className="ct">{waiting}</span>}
            {id === "fold" && needing > 0 && <span className="ct">{needing}</span>}
          </button>
        ))}
      </div>
      <div className="sbody" id="brain-panel" role="tabpanel" aria-labelledby={`brain-tab-${tab}`} tabIndex={0}>
        <Alerts r={r} adminOn={adminOn} how={how} clock={clock} />
        {tab === "set" && <SettingsTab r={r} adminOn={adminOn} state={state} harnesses={known} ask={ask} setAsk={setAsk} go={move} />}
        {tab === "status" && <StatusTab key={r.key} r={r} adminOn={adminOn} clock={clock} />}
        {tab === "fold" && <FoldersTab r={r} adminOn={adminOn} harnesses={known} api={sync} rev={state.version} escape={escape} onRows={countRows} target={target} shownMark={shownMark} />}
        {tab === "dirs" && <DirsTab r={r} />}
        {tab === "own" && <OwnTab r={r} adminOn={adminOn} harnesses={known} state={state} />}
        {tab === "maint" && <MaintainerTab r={r} adminOn={adminOn} state={state} />}
        {state.err && (
          <div className="err" role="alert">
            {state.err}
          </div>
        )}
        <p className="vh" role="status">
          {state.said}
        </p>
      </div>
      <div className="sfoot">
        <span className="grow">{r.refused ? "Nothing here can be changed until this machine connects again." : "Changes save as you make them and take effect at the next session."}</span>
        <button type="button" className="btn" onClick={close}>
          Close
        </button>
      </div>
    </Modal>
  );
}
