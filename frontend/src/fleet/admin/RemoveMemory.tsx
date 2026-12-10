// Delete a memory, or purge it for an exposed secret (#1403, SPEC 13.3, mockup/podium-admin-memories.html "delete and purge"). Both are told to the people they belong to, with the Admin's name and the reason typed
// here; an Admin who is a member of the project does it as a maintainer, which is logged and tells no one, and owes no reason for a delete. A purge removes every copy at once and cannot be undone, so it always asks
// for the reason. The reason is shown to the people told, so the server refuses one that looks like a secret, and the page says so under the box. Neither answer holds any text of the memory.
import { useRef, useState } from "react";
import { IconWarn } from "../components/Icons";
import { Modal } from "../components/Modal";
import { AdminError, type AdminApi } from "./adminApi";
import { toldNames } from "./brainAdmin";
import { lockOn401 } from "./useList";

const REASON_MAX = 300;

/** What the server answers to a delete: when it is gone for good, and how many were told. */
export interface Removed {
  id: string;
  trashedAt?: number | null;
  endsAt?: number | null;
  told: number;
  sessions: number;
  asMaintainer: boolean;
  note?: string;
}

export function RemoveMemory(props: {
  api: AdminApi;
  id: string;
  /** The memory's title, for the heading. */
  name: string;
  purge: boolean;
  /** Whose it is: a person's, or a project's the Admin may or may not maintain. */
  owner: { kind: "person" | "project"; name: string };
  /** The Admin is a member of the project: a maintainer's act, which tells no one. */
  member: boolean;
  /** Who is told, as the read said. */
  told: { names: string[]; more: number } | undefined;
  onClose: () => void;
  onDone: (r: Removed) => void;
  onLocked: () => void;
}) {
  const { purge, owner, member } = props;
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const names = props.told?.names ?? [];
  const tells = !member && (owner.kind === "person" || names.length > 0);
  const many = (props.told?.names.length ?? 0) + (props.told?.more ?? 0) > 1;
  const needs = purge || !member;

  let who = "This is a maintainer's act. It is logged, and nobody gets a notice.";
  if (owner.kind === "person") who = `${owner.name} is told, with your name and your reason.`;
  else if (tells && props.told) who = `${toldNames(props.told)} ${many ? "are" : "is"} told, with your name and your reason.`;
  else if (!member) who = "Nobody else is on this project to tell. The Admin log still records it.";
  const text = purge
    ? `Every copy is removed at once and cannot be restored: the text, every version, requests, offers, uploads, the search index, and offline copies at their next contact. ${who}`
    : `It moves to Recently deleted. Agents stop getting it now. ${owner.kind === "person" ? `${owner.name} can restore it.` : "A maintainer can restore it."} ${member ? "" : "Podium never deletes a file on a person's machine. "}${who}`;
  let yes = "Delete";
  if (purge) yes = "Purge";
  else if (tells) yes = owner.kind === "person" ? `Delete and tell ${owner.name}` : many ? "Delete and tell them" : `Delete and tell ${names[0] ?? "them"}`;

  const send = async () => {
    const why = reason.trim();
    if (needs && !why) {
      setErr("Write a reason.");
      return field.current?.focus();
    }
    setBusy(true);
    try {
      const body = why ? { reason: why } : {};
      const r = purge ? await props.api<Removed>("POST", `/brain/purge/${props.id}`, body) : await props.api<Removed>("DELETE", `/brain/memories/${props.id}`, body);
      props.onDone(r);
    } catch (e) {
      setBusy(false);
      if (lockOn401(e, props.onLocked)) return;
      setErr(e instanceof AdminError || e instanceof Error ? e.message : "that did not work");
      field.current?.focus();
    }
  };

  return (
    <Modal titleId="remove-memory-h" title={purge ? <>Purge {props.name}: exposed secret</> : <>Delete {props.name}?</>} onClose={props.onClose} className="sm sg-adm" role="alertdialog" describedBy="remove-memory-d" initialFocus={cancel}>
      <div className="sbody">
        <div className="callout mm-ask" id="remove-memory-d">
          <IconWarn className="wicon" />
          <p>{text}</p>
        </div>
        {purge && (
          <div className="mm-quote mm-gap">
            <b>Rotate the secret.</b> A purge does not reach files already on a person's machine, and an agent may have read it. Purging is not enough.
          </div>
        )}
        {needs && (
          <div className="f mm-gap">
            <label htmlFor="remove-why">Reason</label>
            <textarea
              id="remove-why"
              ref={field}
              className="field mm-mid"
              maxLength={REASON_MAX}
              value={reason}
              aria-describedby={`remove-why-h${err ? " remove-why-e" : ""}`}
              aria-invalid={err ? true : undefined}
              onChange={(e) => {
                setReason(e.target.value);
                setErr("");
              }}
            />
            <span className="hint" id="remove-why-h">
              {purge ? "Say what leaked and where, never the value itself." : "Do not repeat the memory's text."}
            </span>
            {err && (
              <p className="mm-ferr" role="alert" id="remove-why-e">
                <IconWarn />
                {err}
              </p>
            )}
          </div>
        )}
        {!needs && err && (
          <div className="err" role="alert">
            {err}
          </div>
        )}
      </div>
      <div className="sfoot">
        <span className="grow" />
        <button ref={cancel} type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="btn bad" disabled={busy} data-testid="remove-memory-yes" onClick={() => void send()}>
          {yes}
        </button>
      </div>
    </Modal>
  );
}
