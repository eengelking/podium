// The dialogs of a memory's page that the page itself asks (#1675, mockup/podium-align-my-memories.html section 16): Change the project of, Delete, and Restore this version. Each says what will happen before it does.
import { useRef, useState } from "react";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { PickBox } from "./MemoryListParts";
import { untilWord } from "./MemoryListDialogs";

/** Change the project of a memory of one's own: a search to pick over the person's projects (and Global, for a user or feedback memory), with what the move does. */
export function MoveDialog({ name, project, type, projects, busy, onMove, onClose }: { name: string; project: string; type: string; projects: { id: number; name: string }[]; busy: boolean; onMove: (to: number | null) => void; onClose: () => void }) {
  const globalOk = type === "user" || type === "feedback";
  const items = [...projects.filter((p) => p.name !== project).map((p) => ({ value: String(p.id), name: p.name })), ...(globalOk && project !== "Global" ? [{ value: "global", name: "Global" }] : [])];
  const [to, setTo] = useState(items[0]?.value ?? "");
  const chosen = items.find((x) => x.value === to);
  return (
    <Modal titleId="mv-title" title={`Change the project of ${name}`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <PickBox id="mv" label="Move it to" placeholder="Search projects" one="project" many="projects" value={to} shown={chosen?.name ?? ""} items={items} none={(x) => `No project matches “${x}”.`} onPick={setTo} />
        <span className="hint">
          Only your own personal memory can change project. Agents in {project} stop getting it. The move is recorded in its history.
          {globalOk ? "" : " Global holds only user and feedback memories."}
        </span>
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={busy || !chosen} onClick={() => onMove(to === "global" ? null : Number(to))}>
          Move
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Delete a memory (a maintainer removes a project one): the warning with the day it waits until in Recently deleted, and Delete or Cancel, which has the focus. */
export function DeleteMemoryDialog({ name, project, now, busy, onDelete, onClose }: { name: string; project: boolean; now: number; busy: boolean; onDelete: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Modal titleId="del-title" title={`${project ? "Remove" : "Delete"} ${name}?`} role="alertdialog" describedBy="del-desc" className="sm mm-form" wrapClass="adminv" initialFocus={cancel} onClose={onClose}>
      <div className="sbody">
        <div className="callout mm-ask" id="del-desc">
          <IconWarn className="wicon" />
          <p>
            {project ? "Members and agents stop getting it now, and the project's log keeps who removed it." : "Your agents stop getting it now."} It waits in Recently deleted, with its text, until {untilWord(now)}. You can read it and restore it there until then.
          </p>
        </div>
      </div>
      <div className="sfoot">
        <button type="button" className="btn bad" disabled={busy} onClick={onDelete}>
          {project ? "Remove" : "Delete"}
        </button>
        <button ref={cancel} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Restore a version: its text becomes a new version, and nothing is lost. */
export function RestoreVersionDialog({ when, shared, busy, onYes, onClose }: { when: string; shared: boolean; busy: boolean; onYes: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Modal titleId="rv-title" title="Restore this version?" role="alertdialog" describedBy="rv-desc" className="sm mm-form" wrapClass="adminv" initialFocus={cancel} onClose={onClose}>
      <div className="sbody">
        <p id="rv-desc" className="mm-q">
          The text from {when} becomes a new version.{shared ? " Members see it at once." : ""} Nothing is lost: the current text stays in History.
        </p>
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={busy} onClick={onYes}>
          Restore this version
        </button>
        <button ref={cancel} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
