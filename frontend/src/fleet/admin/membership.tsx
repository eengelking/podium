// Adding and removing one membership, from a person's list or a group's (#1390). A change is saved at once; only Administrators asks
// first, and an Admin who takes themselves out of it goes to the sign-in.
import { useEffect, useRef, useState, type RefObject } from "react";
import { IconWarn } from "../components/Icons";
import { AdminError, type AdminApi, type PersonMembership } from "./adminApi";
import { ADMINISTRATORS } from "./groupWords";
import { failText, useList } from "./useList";

type Who = Pick<PersonMembership, "id" | "name" | "groupCount" | "soleOtherGroup">;
export interface Change {
  add: boolean;
  person: Who;
  group: { id: number; name: string; builtIn: boolean };
}

export interface Membership {
  ask: Change | null;
  err: string;
  note: string;
  me: number | null;
  /** Starts a change: Administrators asks first, anything else is saved. */
  choose: (c: Change) => void;
  confirm: () => void;
  cancel: () => void;
}

/** A refusal says why in the server's own words; a failure says what was being done, and that nothing changed when the server said so. */
function changeFailure(c: Change, e: unknown): string {
  const what = `Could not ${c.add ? "add" : "remove"} ${c.person.name} ${c.add ? "to" : "from"} ${c.group.name}`;
  if (!(e instanceof AdminError)) return `${what} (${failText(e)}).`;
  return e.status < 500 ? failText(e) : `${what} (HTTP ${e.status}). Nothing was changed.`;
}

export function useMembership(opts: {
  api: AdminApi;
  onLocked: () => void;
  /** The Admin has just removed their own right to be here. */
  onRemovedSelf: () => void;
  /** After a change, or a refused one: the lists are read again. */
  onChanged: () => void;
  /** The field that takes the focus back. */
  back: RefObject<HTMLInputElement | null>;
  /** Takes it in place of a field that is disabled. */
  instead?: RefObject<HTMLButtonElement | null>;
  /** The name the status line says: the group in a person's list, the person in a group's. */
  named: (c: Change) => string;
}): Membership {
  const [ask, setAsk] = useState<Change | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  // Who this session is, so the question can say "yourself" (#1390).
  const session = useList<{ personId?: number | null }>(opts.api, "/session", opts.onLocked);
  const focusBack = () => (opts.back.current?.disabled ? opts.instead : opts.back)?.current?.focus();
  const send = async (c: Change) => {
    setAsk(null);
    setNote("");
    try {
      const out = await opts.api<{ changed?: boolean; locked?: boolean }>(c.add ? "PUT" : "DELETE", `/people/${c.person.id}/groups/${c.group.id}`);
      if (out.locked) return opts.onRemovedSelf();
      setErr("");
      // Nothing was written to the log when it was already so (another Admin got there first, or a second click).
      if (out.changed !== false) setNote(`${c.add ? "Added" : "Removed"} ${opts.named(c)}. It is in the Admin log.`);
    } catch (e) {
      if (e instanceof AdminError && e.status === 401) return opts.onLocked();
      setErr(changeFailure(c, e));
    }
    opts.onChanged();
    focusBack();
  };
  return {
    ask,
    err,
    note,
    me: session.data?.personId ?? null,
    choose: (c) => {
      setErr("");
      setNote("");
      if (c.group.name === ADMINISTRATORS) setAsk(c);
      else void send(c);
    },
    confirm: () => {
      if (ask) void send(ask);
    },
    cancel: () => {
      setAsk(null);
      focusBack();
    },
  };
}

function words(c: Change, me: number | null): { title: string; body: string; button: string; danger: boolean } {
  const { name } = c.person;
  if (c.add) return { title: `Add ${name} to Administrators?`, body: "They can open Admin with their own name and token, and manage every person, group, reporter and setting there.", button: "Add to Administrators", danger: false };
  const rest = c.person.groupCount - 1;
  let other = `${rest} groups`;
  if (rest === 1) other = c.person.soleOtherGroup ? `group, ${c.person.soleOtherGroup}` : "group";
  const button = "Remove from Administrators";
  if (c.person.id === me) {
    return { title: "Remove yourself from Administrators?", body: `You can no longer open Admin with your token, and this Admin session locks as soon as you confirm. Another Administrator or the admin secret can add you again.${rest > 0 ? ` You stay in your other ${other}.` : " You are then in no group."}`, button, danger: true };
  }
  return { title: `Remove ${name} from Administrators?`, body: `They can no longer open Admin with their token or act as an Admin in the console. Their open Admin session locks.${rest > 0 ? ` They stay in their other ${other}.` : " They are then in no group."}`, button, danger: true };
}

/** An in-place question: its heading, what will happen, the button that does it and Cancel. Focus goes to the button. */
export function AskCallout(props: { title: string; body: string; button: string; danger?: boolean; onYes: () => void; onNo: () => void }) {
  const yes = useRef<HTMLButtonElement>(null);
  // Moved in code, not with autoFocus, which Sonar flags (S9379).
  useEffect(() => {
    yes.current?.focus();
  }, [props.title]);
  return (
    <div className="callout" role="alert" onKeyDown={(e) => e.key === "Escape" && props.onNo()}>
      <IconWarn className="wicon" />
      <h3>{props.title}</h3>
      <p>{props.body}</p>
      <p className="formacts">
        <button ref={yes} type="button" className={props.danger ? "btn dng" : "btn"} onClick={props.onYes}>
          {props.button}
        </button>
        <button type="button" className="btn" onClick={props.onNo}>
          Cancel
        </button>
      </p>
    </div>
  );
}

/** The question and the failure of a membership change, as a list dialog shows them above its list. */
export function ChangeLines({ m }: { m: Membership }) {
  return (
    <>
      {m.ask && <AskCallout {...words(m.ask, m.me)} onYes={m.confirm} onNo={m.cancel} />}
      {m.err && (
        <div className="err" role="alert">
          {m.err}
        </div>
      )}
    </>
  );
}

/** Remove, which asks first for Administrators and says so with its three dots. */
export function RemoveButton({ label, admins, onClick }: { label: string; admins: boolean; onClick: () => void }) {
  return (
    <button type="button" className="btn sm" aria-label={label} onClick={onClick}>
      {admins ? "Remove…" : "Remove"}
    </button>
  );
}
