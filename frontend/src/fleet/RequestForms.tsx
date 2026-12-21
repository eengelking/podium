// The forms of the project requests (#1404, SPEC 13.3, mockup/podium-align-project-requests.html sheets 1b, 1c, 2, 6a and 6d): Suggest a change (update, remove or link) on a project memory, Submit to a project
// on one of a person's own memories, Flag, and Clear flags. Every window says who decides and what happens next, and the warning about an address or a home folder path sits above the buttons and blocks nothing.
// What a person types is data: it is sent as text and drawn as text.
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject } from "react";
import "./chat.css";
import { IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { codeOf, refusalOf } from "./memoriesView";
import { Findings } from "./requestParts";
import { ReasonCount } from "./MemorySections";
import type { MemoriesApi, RequestsApi, RequestWarning, SubmitBody } from "./respondApi";

const BODY_MAX = 10_000;
const WHY_MAX = 300;

/** What the server refused, in words that say what went wrong and what to try. */
function sendRefusal(e: unknown): string {
  const code = codeOf(e);
  if (code === "stale-request") return "The request was not sent. The memory changed while you were writing. Start again from the new version.";
  if (code === "secret-found") return `The request was not sent. ${refusalOf(e)}`;
  if (code === "not-a-member") return `You cannot send a request to this project. ${refusalOf(e)}`;
  return `The request was not sent. ${refusalOf(e)}`;
}

interface PickItem {
  id: string | number;
  name: string;
  sub: string;
}

/** A search box with the app's suggestion list (Chat's @ list), as the board draws it for a project or a memory: type to narrow, Up and Down choose, Enter picks, Escape closes the list. */
function LocalPick({ label, items, onPick, escapeRef, placeholder, many }: { label: string; items: PickItem[]; onPick: (i: PickItem) => void; escapeRef?: MutableRefObject<(() => boolean) | null>; placeholder?: string; many: string }) {
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const shown = useMemo(() => items.filter((i) => i.name.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8), [items, q]);
  if (escapeRef)
    escapeRef.current = () => {
      if (!open) return false;
      setOpen(false);
      return true;
    };
  const pick = (i: number) => {
    const row = shown[i];
    if (!row) return;
    setQ(row.name);
    setOpen(false);
    onPick(row);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (shown.length) setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === "Enter") {
      if (open) {
        e.preventDefault();
        pick(at);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <div className="f cr-wrap mm-combo">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        className="field"
        type="search"
        role="combobox"
        aria-expanded={open && shown.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={open && shown.length > 0 ? `${id}-o${at}` : undefined}
        autoComplete="off"
        placeholder={placeholder}
        value={q}
        onChange={(e) => (setQ(e.target.value), setOpen(true), setAt(0))}
        onClick={() => setOpen(true)}
        onKeyDown={key}
      />
      <ul className="ch-ac mm-pick" id={`${id}-list`} role="listbox" aria-label={many} hidden={!open}>
        {shown.map((p, i) => (
          <li key={p.id} id={`${id}-o${i}`} role="option" aria-selected={i === at} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(i)}>
            <span className="t">
              <span className="h">{p.name}</span>
              <span className="r">{p.sub}</span>
            </span>
          </li>
        ))}
        <li className="ft" role="presentation">
          {shown.length === 0 ? `No ${many} matches.` : `Showing ${shown.length} of ${items.length}`}
        </li>
      </ul>
    </div>
  );
}

/** The warning of a text, asked of the server before it is sent (it changes nothing there), again when the text rests for a moment. */
function useWarnings(api: RequestsApi, projectId: number | null, body: SubmitBody | null, key: string) {
  const [state, setState] = useState<{ warnings: RequestWarning[]; stale: boolean; checked: boolean }>({ warnings: [], stale: false, checked: false });
  useEffect(() => {
    if (projectId === null || body === null) return;
    let live = true;
    const t = setTimeout(() => {
      api.warnings(projectId, body).then(
        (r) => live && setState({ warnings: r.warnings, stale: r.stale, checked: true }),
        () => live && setState({ warnings: [], stale: false, checked: true }),
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
    // The body's own fields are in `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, projectId, key]);
  return state;
}

export interface SuggestMemory {
  id: string;
  name: string;
  description: string;
  type: string;
  body: string;
  tags: string[];
  /** The id of the version the person is looking at, which every request names. */
  version: string;
}

/**
 * Suggest a change on a project memory: a menu of Update, Remove and Link, and the window each opens. The form holds the version it was opened from; when the memory moves meanwhile it says so and offers a fresh
 * start, and sending from the old version is off (1c).
 */
export function SuggestChange({ requests, memories, projectId, projectName, memory, versionNumber, latest, decides, onSent }: {
  requests: RequestsApi;
  memories: MemoriesApi;
  projectId: number;
  projectName: string;
  memory: SuggestMemory;
  versionNumber: number;
  latest?: { by: string; ago: string };
  /** Who decides, as a sentence's start: "Priya Raman and Sam Okafor decide". */
  decides: string;
  onSent: (said: string) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [mode, setMode] = useState<"update" | "remove" | "link" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!menu || !trigger.current || !box.current) return;
    const r = trigger.current.getBoundingClientRect();
    box.current.style.top = `${Math.round(r.bottom + 4)}px`;
    box.current.style.left = `${Math.max(8, Math.round(r.left))}px`;
    box.current.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const esc = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        trigger.current?.focus();
      }
    };
    const outside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node) && e.target !== trigger.current) setMenu(false);
    };
    document.addEventListener("keydown", esc);
    document.addEventListener("mousedown", outside);
    return () => {
      document.removeEventListener("keydown", esc);
      document.removeEventListener("mousedown", outside);
    };
  }, [menu]);
  /** Up, Down, Home and End move through the items, as in the app's other menu; Tab leaves it and closes it. */
  const moveInMenu = (e: KeyboardEvent<HTMLElement>) => {
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key as "Home"];
    if (to !== undefined) {
      e.preventDefault();
      items[to]?.focus();
    } else if (e.key === "Tab") setMenu(false);
  };
  const choose = (m: "update" | "remove" | "link") => {
    setMenu(false);
    setMode(m);
  };
  const close = () => {
    setMode(null);
    trigger.current?.focus();
  };
  const sent = (said: string) => {
    setMode(null);
    onSent(said);
  };
  const who = decides;
  return (
    <>
      <button ref={trigger} type="button" className="btn pri" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        Suggest a change…
      </button>
      {menu && (
        <div ref={box} className="menubox" role="menu" tabIndex={-1} aria-label="Suggest a change" onKeyDown={moveInMenu}>
          <div className="mgh" aria-hidden="true">
            Suggest a change to this memory
          </div>
          <button type="button" className="mi" role="menuitem" onClick={() => choose("update")}>
            Update its text…
          </button>
          <button type="button" className="mi" role="menuitem" onClick={() => choose("remove")}>
            Remove it…
          </button>
          <button type="button" className="mi" role="menuitem" onClick={() => choose("link")}>
            Link it to another memory…
          </button>
        </div>
      )}
      {mode === "update" && <UpdateForm requests={requests} projectId={projectId} memory={memory} versionNumber={versionNumber} latest={latest} who={who} onClose={close} onSent={sent} />}
      {mode === "remove" && <RemoveForm requests={requests} projectId={projectId} memory={memory} versionNumber={versionNumber} who={who} onClose={close} onSent={sent} />}
      {mode === "link" && <LinkForm requests={requests} memories={memories} projectId={projectId} projectName={projectName} memory={memory} versionNumber={versionNumber} who={who} onClose={close} onSent={sent} />}
    </>
  );
}

function WhyField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="f">
      <label htmlFor={id}>Why (optional)</label>
      <textarea id={id} className="field mm-short-ta" rows={2} maxLength={WHY_MAX} value={value} onChange={(e) => onChange(e.target.value)} />
      <span className="hint">Up to {WHY_MAX} characters. Maintainers read it with the diff.</span>
    </div>
  );
}

function Failed({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="mm-ferr" role="alert">
      <IconX />
      <span>{text}</span>
    </div>
  );
}

function UpdateForm({ requests, projectId, memory, versionNumber, latest, who, onClose, onSent }: { requests: RequestsApi; projectId: number; memory: SuggestMemory; versionNumber: number; latest?: { by: string; ago: string }; who: string; onClose: () => void; onSent: (said: string) => void }) {
  // The version the form was opened from, and what it was written against: a memory that moves on leaves the form behind, and the form says so.
  const [from, setFrom] = useState({ id: memory.version, number: versionNumber });
  const [text, setText] = useState(memory.body);
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const behind = memory.version !== from.id;
  const body = useMemo((): SubmitBody => ({ action: "update", memoryId: memory.id, version: from.id, body: text }), [memory.id, from.id, text]);
  const found = useWarnings(requests, projectId, behind ? null : body, `${from.id}|${text}`);
  const over = text.length > BODY_MAX;
  const empty = text.trim() === "";
  const send = async () => {
    if (behind || over || empty || busy) return;
    setBusy(true);
    try {
      await requests.send(projectId, { ...body, ...(why.trim() ? { reason: why.trim() } : {}) });
      onSent(`Request sent. ${who} it. ${memory.name} is unchanged.`);
    } catch (e) {
      setErr(sendRefusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="sg-title" title="Suggest an update" sub={`${memory.name}, from version ${from.number}`} className="sm mm-rm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        {behind && (
          <div className="callout mm-ask" id="sg-behind" data-testid="request-behind">
            <IconWarn className="wicon" />
            <p>
              <b>This memory changed.</b> {latest ? `${latest.by} made version ${versionNumber} ${latest.ago}. ` : ""}Your request would be made from version {from.number}, and a request from an old version cannot be approved. Start again from version {versionNumber} to keep your change.
            </p>
          </div>
        )}
        <div className="f">
          <label htmlFor="sg-text">Proposed text</label>
          <textarea id="sg-text" className="field mm-tall" rows={8} value={text} aria-invalid={over ? "true" : undefined} onChange={(e) => setText(e.target.value)} />
          <span className="hint">Up to {BODY_MAX.toLocaleString("en-US")} characters. The maintainers see the change as a diff.</span>
          {over && (
            <p className="mm-ferr" role="alert">
              <IconX />
              The proposed text is over {BODY_MAX.toLocaleString("en-US")} characters. Shorten it and send it again.
            </p>
          )}
        </div>
        {!behind && <WhyField id="sg-why" value={why} onChange={setWhy} />}
        {!behind && <Findings warnings={found.warnings} subject="This text" reader="Everyone in the project can read a project memory, and so can their agents. Check that you want them in it." />}
        {!behind && (
          <p className="hint mm-nomargin">
            {who}. You are told here and in your session when they do. Version {from.number} stays as it is until then.
          </p>
        )}
        <Failed text={err} />
      </div>
      <div className="sfoot">
        {behind ? (
          <>
            <button type="button" className="btn pri" onClick={() => (setFrom({ id: memory.version, number: versionNumber }), setErr(""))}>
              Start again from version {versionNumber}
            </button>
            <button type="button" className="btn" aria-disabled="true" aria-describedby="sg-behind">
              Send from version {from.number}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn pri" aria-disabled={over || empty || busy ? "true" : undefined} aria-describedby={over || empty ? "sg-off" : undefined} onClick={() => void send()}>
              Send request
            </button>
            {(over || empty) && (
              <span className="hint grow mm-nomargin" id="sg-off">
                {empty ? "Off: there is no text to send." : `Off: the proposed text is over ${BODY_MAX.toLocaleString("en-US")} characters.`}
              </span>
            )}
          </>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function RemoveForm({ requests, projectId, memory, versionNumber, who, onClose, onSent }: { requests: RequestsApi; projectId: number; memory: SuggestMemory; versionNumber: number; who: string; onClose: () => void; onSent: (said: string) => void }) {
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await requests.send(projectId, { action: "remove", memoryId: memory.id, version: memory.version, ...(why.trim() ? { reason: why.trim() } : {}) });
      onSent(`Request sent. ${who} it. ${memory.name} is unchanged.`);
    } catch (e) {
      setErr(sendRefusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="sg-title" title="Ask to remove this memory?" sub={`${memory.name}, from version ${versionNumber}`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <p className="mm-nomargin">
          A maintainer can approve it, and it then moves to Recently deleted. Until then it stays as it is. {who}. You are told here and in your session when they do.
        </p>
        <WhyField id="sg-why" value={why} onChange={setWhy} />
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={busy ? "true" : undefined} onClick={() => void send()}>
          Send request
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

function LinkForm({ requests, memories, projectId, projectName, memory, versionNumber, who, onClose, onSent }: { requests: RequestsApi; memories: MemoriesApi; projectId: number; projectName: string; memory: SuggestMemory; versionNumber: number; who: string; onClose: () => void; onSent: (said: string) => void }) {
  const [items, setItems] = useState<PickItem[]>([]);
  const [target, setTarget] = useState<PickItem | null>(null);
  const [kind, setKind] = useState<"related" | "supersedes">("related");
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const closeList = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    let live = true;
    memories.list({ project: projectId, kind: "project", pageSize: 100, sort: "changed" }).then(
      (r) => live && setItems(r.rows.filter((m) => m.id !== memory.id).map((m) => ({ id: m.id, name: m.name, sub: m.description }))),
      (e: unknown) => live && setErr(`The memories of ${projectName} could not be listed. ${refusalOf(e)}`),
    );
    return () => {
      live = false;
    };
  }, [memories, projectId, projectName, memory.id]);
  const send = async () => {
    if (!target || busy) return;
    setBusy(true);
    try {
      await requests.send(projectId, { action: "link", memoryId: memory.id, version: memory.version, targetMemory: String(target.id), linkKind: kind, ...(why.trim() ? { reason: why.trim() } : {}) });
      onSent(`Request sent. ${who} it. ${memory.name} is unchanged.`);
    } catch (e) {
      setErr(sendRefusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="sg-title" title="Link this memory to another" sub={`${memory.name}, from version ${versionNumber}`} className="sm mm-form" wrapClass="adminv" onClose={onClose} onEscape={() => closeList.current?.() ?? false}>
      <div className="sbody">
        <LocalPick label="The other memory" items={items} many="memories" placeholder="Search the memories of this project by name" escapeRef={closeList} onPick={setTarget} />
        <fieldset className="mm-opts">
          <legend>How they are linked</legend>
          <label>
            <input type="radio" name="lk" checked={kind === "related"} onChange={() => setKind("related")} />
            <span>
              Related
              <span className="hint"> They are about the same thing.</span>
            </span>
          </label>
          <label>
            <input type="radio" name="lk" checked={kind === "supersedes"} onChange={() => setKind("supersedes")} />
            <span>
              Replaces
              <span className="hint"> This memory replaces the other one.</span>
            </span>
          </label>
        </fieldset>
        <WhyField id="sg-why" value={why} onChange={setWhy} />
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={target && !busy ? undefined : "true"} aria-describedby={target ? undefined : "lk-off"} onClick={() => void send()}>
          Send request
        </button>
        {!target && (
          <span className="hint grow mm-nomargin" id="lk-off">
            Pick a memory first.
          </span>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

export interface OwnMemory {
  id: string;
  name: string;
  body: string;
  version: string;
  project: { id: number; name: string } | null;
}

/**
 * Submit one of a person's own memories to a project as a copy in a request. A memory of a project has nothing to pick; a Global memory asks for the project with a search box of the projects the person belongs to.
 * The warning about an address or a home folder path is listed above the buttons, and blocks nothing. The memory stays the person's and does not change.
 */
export function SubmitToProject({ requests, memory, projects, onClose, onSent }: { requests: RequestsApi; memory: OwnMemory; projects: { id: number; name: string }[]; onClose: () => void; onSent: (said: string) => void }) {
  const [project, setProject] = useState<{ id: number; name: string } | null>(memory.project);
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const closeList = useRef<(() => boolean) | null>(null);
  const body = useMemo((): SubmitBody => ({ action: "add", sourceMemory: memory.id, version: memory.version }), [memory.id, memory.version]);
  const found = useWarnings(requests, project?.id ?? null, project ? body : null, `${project?.id}|${memory.version}`);
  const send = async () => {
    if (!project || busy) return;
    setBusy(true);
    try {
      await requests.send(project.id, { ...body, ...(why.trim() ? { reason: why.trim() } : {}) });
      onSent(`Request sent. ${project.name}'s maintainers decide it. ${memory.name} is unchanged.`);
    } catch (e) {
      setErr(sendRefusal(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="sb-title" title={project ? `Submit to ${project.name}` : "Submit to a project"} sub={`${memory.name}, your ${memory.project ? "memory" : "Global memory"}`} className="sm mm-rm mm-form" wrapClass="adminv" onClose={onClose} onEscape={() => closeList.current?.() ?? false}>
      <div className="sbody">
        <p className="mm-nomargin">
          {project ? `A copy of this memory goes to ${project.name}'s maintainers as a request to add it. Your memory stays as it is and stays yours.` : "A copy goes to the project's maintainers as a request to add it. Your Global memory stays as it is."}
        </p>
        {!memory.project && <LocalPick label="Project" items={projects.map((p) => ({ id: p.id, name: p.name, sub: "You are a member" }))} many="projects" escapeRef={closeList} onPick={(p) => setProject({ id: Number(p.id), name: p.name })} />}
        {project && (
          <>
            <div className="f">
              <span className="lab">The copy</span>
              <pre className="mm-text mm-copy" data-testid="submit-copy">
                {memory.body}
              </pre>
            </div>
            <Findings warnings={found.warnings} subject="This text" reader={`Everyone in ${project.name} can read a project memory, and so can their agents. Check that you want them in it.`} />
            {found.checked && found.warnings.length === 0 && <p className="hint mm-nomargin">No network address or home folder path found.</p>}
            <WhyField id="sb-why" value={why} onChange={setWhy} />
          </>
        )}
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={project && !busy ? undefined : "true"} aria-describedby={project ? undefined : "sb-off"} onClick={() => void send()}>
          Submit a copy
        </button>
        {!project && (
          <span className="hint grow mm-nomargin" id="sb-off">
            Pick a project first.
          </span>
        )}
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

const FLAG_REASONS = [
  ["wrong", "Wrong", "It says something that is not true."],
  ["outdated", "Outdated", "It was true, and is not now."],
  ["unsafe", "Unsafe", "It could lead an agent to do harm."],
] as const;

/** A member flags a project memory with a reason. The dialog says who is told and what happens when enough different people have flagged it. */
export function FlagDialog({ memories, memory, told, limit, onClose, onDone }: { memories: MemoriesApi; memory: { id: string; name: string }; told: string; limit?: number; onClose: () => void; onDone: (said: string) => void }) {
  const [reason, setReason] = useState<(typeof FLAG_REASONS)[number][0]>("wrong");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const flag = async () => {
    setBusy(true);
    try {
      await memories.flag(memory.id, reason);
      onDone(`Flagged. ${told}.`);
    } catch (e) {
      setErr(`Not flagged. ${refusalOf(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const enough = limit ? `${limit} different people` : "enough different people";
  return (
    <Modal titleId="fl-title" title="Flag this memory?" sub={memory.name} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <fieldset className="mm-opts">
          <legend>Why?</legend>
          {FLAG_REASONS.map(([k, label, help]) => (
            <label key={k}>
              <input type="radio" name="fr" checked={reason === k} onChange={() => setReason(k)} />
              <span>
                {label}
                <span className="hint"> {help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <p className="hint mm-nomargin">
          {told}, with your name. It stays visible. When {enough} have flagged it, members and agents no longer get it until a maintainer clears the flags.
        </p>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn bad" disabled={busy} onClick={() => void flag()}>
          Flag
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/**
 * Clear a flag (#1675, the board's section 33): the flagger clears their own, a maintainer every flag on the memory, each with a reason of 10 to 500 characters. The reason is checked and not stored: the memory's Log, which never holds free text, keeps who cleared it. The weight the flags took is given back.
 */
export function ClearFlagDialog({ memories, memory, all, onClose, onDone }: { memories: MemoriesApi; memory: { id: string; name: string }; all: boolean; onClose: () => void; onDone: (said: { title: string; text: string }) => void }) {
  const [why, setWhy] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const short = why.trim().length < 10;
  const clear = async () => {
    if (short) return setErr("Say why in at least 10 characters.");
    setBusy(true);
    try {
      await (all ? memories.clearFlags(memory.id, why.trim()) : memories.clearMyFlag(memory.id, why.trim()));
      onDone({ title: all ? "Flags cleared" : "Flag cleared", text: `${memory.name} is Active again. A line in its log says who cleared it.` });
    } catch (e) {
      setErr(`${all ? "The flags were" : "Your flag was"} not cleared. ${refusalOf(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="cf-title" title={all ? `Clear the flags on ${memory.name}?` : `Clear your flag on ${memory.name}?`} className="sm mm-form" wrapClass="adminv" initialFocus={field} onClose={onClose}>
      <div className="sbody">
        <div className="callout mm-ask">
          <IconWarn className="wicon" />
          <p>
            {all ? "Every flag on it is cleared, and the weight the flags took is given back." : "Your flag is cleared, and the weight it took is given back."} The memory goes back to Active. A line in the memory's Log keeps who cleared it.
          </p>
        </div>
        <div className="f mm-gap">
          <label htmlFor="clr-why">Reason (required)</label>
          <textarea
            id="clr-why"
            ref={field}
            className="field"
            rows={3}
            maxLength={500}
            value={why}
            aria-invalid={why !== "" && short}
            aria-describedby="clr-h"
            onChange={(e) => (setWhy(e.target.value), setErr(""))}
          />
          <span className="hint" id="clr-h">
            Say why the flag no longer applies. <ReasonCount len={why.length} />
          </span>
          {why !== "" && short && (
            <p className="mm-ferr" id="clr-err" role="alert">
              <IconWarn />
              Say why in at least 10 characters.
            </p>
          )}
        </div>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={short || busy} onClick={() => void clear()}>
          {all ? "Clear the flags" : "Clear my flag"}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
