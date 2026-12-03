// The dialogs of Admin > Memory projects (#1396): rename a project, move a repository name to another project, and the question before something is taken away.
import { useRef, useState, type ReactNode } from "react";
import { Modal } from "../components/Modal";
import type { AdminApi } from "./adminApi";
import { NAME_PATTERN, NAME_RULE, NAME_WORDS, failWords } from "./projectsApi";
import type { ProjectPick } from "./projectsApi";
import { SearchPick } from "./SearchPick";
import { lockOn401 } from "./useList";

/** One question with a safe Cancel and the change's own button. The words say what is lost; `danger` draws the button as one that cannot be undone. */
export function ConfirmDialog(props: { id: string; title: ReactNode; words: ReactNode; yes: string; danger?: boolean; err?: string; busy?: boolean; onYes: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Modal titleId={props.id} title={props.title} onClose={props.onClose} className="sm sg-adm" role="alertdialog" describedBy={`${props.id}-d`} initialFocus={cancel}>
      <div className="sbody">
        <p id={`${props.id}-d`}>{props.words}</p>
        {props.err && (
          <div className="err" role="alert">
            {props.err}
          </div>
        )}
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button ref={cancel} type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className={props.danger ? "btn bad" : "btn pri"} disabled={props.busy} data-testid="project-confirm-yes" onClick={props.onYes}>
          {props.yes}
        </button>
      </div>
    </Modal>
  );
}

/** Changes the name shown. The repository names still find the project, so nothing a session reports changes. */
export function RenameDialog(props: { api: AdminApi; id: number; name: string; onClose: () => void; onDone: () => void; onLocked: () => void }) {
  const [value, setValue] = useState(NAME_PATTERN.test(props.name) ? props.name : "");
  const [err, setErr] = useState("");
  const save = async () => {
    const v = value.trim();
    if (!NAME_PATTERN.test(v)) return setErr(NAME_WORDS);
    try {
      await props.api("PUT", `/brain/projects/${props.id}`, { name: v });
      props.onDone();
    } catch (e) {
      if (!lockOn401(e, props.onLocked)) setErr(failWords(e, "rename the project"));
    }
  };
  return (
    <Modal titleId="renameProjectTitle" title={<>Rename {props.name}</>} onClose={props.onClose} className="sm sg-adm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="sbody">
          <div className="f">
            <label htmlFor="project-rename">Display name</label>
            <input id="project-rename" className="field" maxLength={60} value={value} aria-describedby="project-rename-h" aria-invalid={err ? true : undefined} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
            <span className="hint" id="project-rename-h">
              {NAME_RULE} Members see the new name. The repository names still find the project.
            </span>
          </div>
          {err && (
            <div className="err" role="alert">
              {err}
            </div>
          )}
        </div>
        <div className="sfoot">
          <span className="grow" />
          <button type="button" className="btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="btn pri">
            Rename
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Moves one repository name to another project, picked by search. The project it leaves keeps at least one name: the server refuses otherwise. */
export function MoveNameDialog(props: { api: AdminApi; from: { id: number; name: string }; repo: string; onClose: () => void; onDone: () => void; onLocked: () => void }) {
  const [to, setTo] = useState<ProjectPick | null>(null);
  const [err, setErr] = useState("");
  const closeList = useRef<(() => boolean) | null>(null);
  const move = async () => {
    if (!to) return;
    try {
      await props.api("PUT", `/brain/projects/${to.id}/names`, { name: props.repo, move: true });
      props.onDone();
    } catch (e) {
      if (!lockOn401(e, props.onLocked)) setErr(failWords(e, `move ${props.repo}`));
    }
  };
  return (
    <Modal titleId="moveNameTitle" title={<>Move {props.repo}</>} sub={`Now in ${props.from.name}`} onClose={props.onClose} onEscape={() => closeList.current?.() ?? false} className="sm sg-adm mm-pop">
      <div className="sbody">
        <SearchPick<ProjectPick>
          api={props.api}
          id="project-move"
          label="Move it to"
          one="project"
          many="projects"
          path="/brain/projects/pick"
          params={{ exclude: props.from.id }}
          escapeRef={closeList}
          onError={(e) => lockOn401(e, props.onLocked)}
          option={(p) => ({ key: p.id, name: p.name, sub: "", off: "" })}
          onPick={(p) => {
            setErr("");
            setTo(p);
          }}
        />
        <p className="hint" role="status">
          {to ? `Sessions in a repository called ${props.repo} will belong to ${to.name}. Sessions already running keep the project they started in.` : "Pick the project that should find sessions by this name."}
        </p>
        {err && (
          <div className="err" role="alert">
            {err}
          </div>
        )}
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="btn pri" disabled={!to} data-testid="project-move-yes" onClick={() => void move()}>
          Move name
        </button>
      </div>
    </Modal>
  );
}
