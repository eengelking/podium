// A pin makes a memory (#1515, mockup/podium-align-chat.html sections 9 to 12): the question a channel pin asks (which project's maintainers get the request, or Just me), and the question an unpin asks
// when the memory holds more than the message, is a project's, or is another person's. Counts only: neither dialog shows any memory's text. Built from the console's own parts (Modal, .callout,
// .kv, .field, the buttons); nothing here is new to the standards.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { PinMemoryInfo, UnpinChoice } from "../chatData";
import { memoriesApi, RespondError, type MemoryOverview } from "../respondApi";
import { Modal } from "./Modal";
// The dialogs draw their facts with `.kv` inside `wrapClass="adminv"`, from the memory pages' stylesheet that holds `:is(.adminv, .sg-adm) .kv`, never the Admin pages' own.
import "../myMemories.css";

/** The value of Just me in the project picker. */
const JUST_ME = "me";

/** A channel's pin (#1515): the person picks a project whose maintainers get the request to keep the message as a project memory, or Just me. Nothing is pinned until they choose. */
export function PinChooseDialog(p: { where: string; busy: boolean; error: string | null; onPin: (memory: number | "me") => void; onClose: () => void }) {
  const titleId = useId();
  const fieldId = useId();
  const [projects, setProjects] = useState<MemoryOverview["projects"] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    memoriesApi
      .overview()
      .then((o) => live && setProjects(o.projects))
      .catch((e: unknown) => live && (setProjects([]), setReadError(e instanceof RespondError ? e.message : "Could not read your projects. Just me still works.")));
    return () => {
      live = false;
    };
  }, []);
  const chosen = value === "" ? null : value === JUST_ME ? JUST_ME : Number(value);
  const project = typeof chosen === "number" ? projects?.find((x) => x.id === chosen) : undefined;
  return (
    <Modal titleId={titleId} title="Pin this message as a memory" sub={p.where} onClose={p.onClose} className="sm" wrapClass="adminv" initialFocus={cancel}>
      <div className="sbody">
        <p>
          The pin stays in <b>{p.where}</b>. Choose a project, and your message goes to its maintainers as a request to add it as a project memory. Nothing is added until a maintainer accepts it. Just me
          makes it your own memory and sends nothing.
        </p>
        <label htmlFor={fieldId}>Project</label>
        <select className="field" id={fieldId} data-testid="chat-pin-project" value={value} onChange={(e) => setValue(e.target.value)} disabled={projects === null}>
          <option value="">{projects === null ? "Reading your projects…" : "Choose a project"}</option>
          {(projects ?? []).map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {x.maintainer ? " (you maintain it)" : ""}
            </option>
          ))}
          <option value={JUST_ME}>Just me</option>
        </select>
        {readError && <p className="hint">{readError}</p>}
        {p.error && (
          <p className="err" role="alert">
            {p.error}
          </p>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" data-testid="chat-pin-send" aria-disabled={chosen === null || p.busy ? true : undefined} onClick={() => chosen !== null && !p.busy && p.onPin(chosen)}>
          {chosen === JUST_ME ? "Pin as my memory" : project?.maintainer ? "Pin and add to the project" : "Send request"}
        </button>
        <button ref={cancel} type="button" className="btn" onClick={p.onClose}>
          Cancel
        </button>
        {chosen === null && <span className="hint">Choose a project first, or Just me.</span>}
      </div>
    </Modal>
  );
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * The unpin question (#1515, section 11): what the pin holds, counts only, and the choices. A personal memory that holds more than the message: keep it (the primary button) or delete it. A project memory: remove
 * the pin, ask its maintainers to remove the memory, or (a maintainer) delete it. An Admin's unpin of another person's pin removes only the pin, and the pinner is told.
 */
export function UnpinDialog(p: { info: PinMemoryInfo; where: string; pinnedBy: string; mine: boolean; busy: boolean; error: string | null; onUnpin: (memory?: UnpinChoice) => void; onClose: () => void }) {
  const titleId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const { info } = p;
  const counts = info.counts;
  const go = (c?: UnpinChoice) => () => !p.busy && p.onUnpin(c);
  const kv =
    counts === null ? null : (
      <dl className="kv" data-testid="chat-unpin-counts">
        <div className="kvrow">
          <dt>Versions</dt>
          <dd>{counts.versions}</dd>
        </div>
        <div className="kvrow">
          <dt>Attached resources</dt>
          <dd>{counts.resources}</dd>
        </div>
        <div className="kvrow">
          <dt>Links to other memories</dt>
          <dd>{counts.links}</dd>
        </div>
        <div className="kvrow">
          <dt>References from its text</dt>
          <dd>{counts.references}</dd>
        </div>
      </dl>
    );
  let words: string;
  let buttons: ReactNode;
  if (!p.mine) {
    words = `${p.pinnedBy} is told that you removed it, in the console and in podium-reporter, with your name. The memory stays active, and is no longer tied to the message.`;
    buttons = (
      <button type="button" className="btn pri" data-testid="chat-unpin-yes" onClick={go()}>
        Unpin and tell {p.pinnedBy}
      </button>
    );
  } else if (info.holds === "project") {
    words = info.maintainer
      ? `This message is a memory of ${info.project ?? "a project"}, which you maintain. Remove only the pin and keep the memory, or delete the memory as well.`
      : `This message is a memory of ${info.project ?? "a project"}, and only its maintainers manage it. Unpinning removes the pin and keeps the memory. To remove the memory as well, ask its maintainers.`;
    buttons = (
      <>
        <button type="button" className="btn pri" data-testid="chat-unpin-keep" onClick={go("keep")}>
          Remove the pin
        </button>
        {info.maintainer ? (
          <button type="button" className="btn bad" data-testid="chat-unpin-delete" onClick={go("delete")}>
            Delete the pin and the memory
          </button>
        ) : (
          <button type="button" className="btn" data-testid="chat-unpin-ask" onClick={go("ask")}>
            Remove the pin and ask to remove the memory
          </button>
        )}
      </>
    );
  } else {
    words = `This message is a memory${counts ? `, with ${plural(counts.versions, "version", "versions")}` : ""}, and things are attached to it. Nothing is removed until you choose.`;
    buttons = (
      <>
        <button type="button" className="btn pri" data-testid="chat-unpin-keep" onClick={go("keep")}>
          Keep the memory, remove the pin
        </button>
        <button type="button" className="btn bad" data-testid="chat-unpin-delete" onClick={go("delete")}>
          Delete the pin and the memory
        </button>
      </>
    );
  }
  return (
    <Modal titleId={titleId} title={p.mine ? "Unpin this message?" : `Unpin ${p.pinnedBy}'s pin?`} sub={p.where} onClose={p.onClose} className="sm" wrapClass="adminv" role="alertdialog" describedBy={`${titleId}-d`} initialFocus={cancel}>
      <div className="sbody" data-testid="chat-unpin-dialog">
        <div className="callout">
          <p id={`${titleId}-d`}>{words}</p>
        </div>
        {kv}
        {p.mine && info.holds === "personal" && <p className="hint">Deleted memories stay in Recently deleted for 30 days.</p>}
        {p.error && (
          <p className="err" role="alert">
            {p.error}
          </p>
        )}
      </div>
      <div className="sfoot">
        {buttons}
        <button ref={cancel} type="button" className="btn" onClick={p.onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Whether a conversation's pin asks for a project (#1515): General, a public channel and a group channel. My group, a Direct Message and a conversation make the pinner's own memory. */
export const asksForProject = (path: string): boolean => (path.startsWith("/channels/") && path !== "/channels/group") || path.startsWith("/group-channels/");

/** Whether an unpin needs the question: anything but the pinner's own memory that holds nothing more, a pending request, or a pin that holds nothing. */
export const unpinAsks = (info: PinMemoryInfo, mine: boolean): boolean => !mine || info.holds === "project" || (info.holds === "personal" && info.related);
