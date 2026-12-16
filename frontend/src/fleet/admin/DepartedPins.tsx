// Admin > People, the pins of people who left (#1515, mockup/podium-align-chat.html section 12, "Assign a departed person's pins"): a person deleted, or no longer able to read a conversation they pinned in, may
// still hold pins, and each pin keeps its memory locked. An Admin gives them to another person, found by name among everyone (not only the page of people in view); a person who cannot read where the pins are is
// listed off, with the reason. Every Admin and the person given them are told; the Admin log has who, whose, to whom and how many. Counts and names only: no message or memory text is shown.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { chatApi, type DepartedPinner, type PinPlaceName, type PinRecipient } from "../chatData";
import { Modal } from "../components/Modal";
import { call, RespondError } from "../respondApi";
import type { AdminApi } from "./adminApi";
import { Panel, Section } from "./Page";
import { SearchPick } from "./SearchPick";

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

type Api = Pick<typeof chatApi, "departedPinners" | "assignPins" | "pinRecipientsPath">;

/** The search-to-pick list reads Chat's own routes: the path it is given is already whole. */
const chatPick: AdminApi = (method, path, body) => call(method, path, body);

/** The section, shown only when someone left with pins standing. */
export function DepartedPins(p: { api?: Api; pick?: AdminApi }) {
  const api = p.api ?? chatApi;
  const [rows, setRows] = useState<DepartedPinner[]>([]);
  const [open, setOpen] = useState<DepartedPinner | null>(null);
  const [said, setSaid] = useState("");
  const load = useCallback(() => {
    api
      .departedPinners()
      .then((r) => setRows(r.people))
      // A sign-in with the admin secret, or an older server, has no such list: the section stays away.
      .catch(() => setRows([]));
  }, [api]);
  useEffect(load, [load]);
  if (rows.length === 0 && said === "") return null;
  return (
    <Section id="admin-departed-pins-h" title="Pins of people who left" help="A pinned message is a memory that cannot be removed while it is pinned. These people were deleted, or can no longer read where they pinned. Give their pins, and the memories the pins hold, to someone else. No message text is shown here.">
      <Panel>
        <p className="hint" role="status">
          {said}
        </p>
        {rows.length > 0 && (
          <table className="ptab" data-testid="admin-departed-pins">
            <caption className="vh">People who left with pins standing</caption>
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Why</th>
                <th scope="col">Pins</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.personId}>
                  <td>{r.name}</td>
                  <td>{r.why === "deleted" ? "Deleted" : "Can no longer read where they pinned"}</td>
                  <td>
                    {plural(r.pins, "pin", "pins")}, with {plural(r.memories, "memory", "memories")}
                  </td>
                  <td>
                    <button type="button" className="btn sm" aria-haspopup="dialog" onClick={() => setOpen(r)}>
                      Assign…
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
      {open && (
        <AssignPinsDialog
          from={open}
          path={api.pinRecipientsPath(open.personId)}
          pick={p.pick ?? chatPick}
          assign={api.assignPins}
          onClose={() => setOpen(null)}
          onDone={(words) => {
            setOpen(null);
            setSaid(words);
            load();
          }}
        />
      )}
    </Section>
  );
}

/** Choose who takes a departed person's pins, by searching everyone. A pin and its memory move together; every Admin and the person who takes them are told. */
/** "a", "a and b", "a, b and c". */
const andList = (xs: readonly string[]): string => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** Places the Admin does not read, by count only (#1647). */
const unread = (n: number): string[] => (n === 0 ? [] : [n === 1 ? "a place you do not read" : `${n} places you do not read`]);
const placeWords = (x: PinPlaceName): string => (x.kind === "public" ? `${x.name} (public channel)` : x.kind === "group" ? `${x.name} (private group channel)` : x.name);

/** Where the pins are, as the board's "data-ml (private group channel), release-notes (public channel)": by name only the places this Admin reads (#1647), and how many others. */
function inWords(from: DepartedPinner): string | null {
  if (!from.places) return null;
  return [...from.places.map(placeWords), ...unread(from.elsewhere ?? 0)].join(", ");
}

/** A person who reads every place, as the board's "Can read data-ml and release-notes". */
function canReadWords(from: DepartedPinner): string {
  const all = [...(from.places ?? []).map((x) => x.name), ...unread(from.elsewhere ?? 0)];
  return all.length === 0 ? "Can read where these pins are" : `Can read ${andList(all)}`;
}

/** A person who cannot take them, as the board's "Cannot read data-ml". */
function cannotWords(r: PinRecipient): string {
  const all = [...(r.cannot ?? []), ...unread(r.cannotElsewhere ?? 0)];
  return all.length === 0 ? "Cannot read a conversation these pins are in" : `Cannot read ${andList(all)}`;
}

function AssignPinsDialog(p: {
  from: DepartedPinner;
  path: string;
  pick: AdminApi;
  assign: (from: number, to: number) => Promise<{ ok: true; pins: number; memories: number }>;
  onClose: () => void;
  onDone: (said: string) => void;
}) {
  const titleId = useId();
  const [person, setPerson] = useState<PinRecipient | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const go = async () => {
    if (!person || busy) return;
    setBusy(true);
    setErr("");
    try {
      const out = await p.assign(p.from.personId, person.id);
      p.onDone(`Gave ${plural(out.pins, "pin", "pins")} and ${plural(out.memories, "memory", "memories")} of ${p.from.name} to ${person.name}. ${person.name} and every Admin were told.`);
    } catch (e) {
      setErr(e instanceof RespondError && e.status < 500 ? e.message : "Could not assign the pins. Nothing moved. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId={titleId} title={`Assign ${p.from.name}'s pins`} onClose={p.onClose} className="sm" wrapClass="adminv" initialFocus={cancel}>
      <div className="sbody">
        <p>{p.from.name} held pins that are still locked. Choose who takes them. A pin and its memory move together. No message text is shown here.</p>
        <dl className="kv" data-testid="admin-departed-pins-where">
          <div className="kvrow">
            <dt>Pins held</dt>
            <dd>
              {p.from.pins}, with {plural(p.from.memories, "memory", "memories")}
            </dd>
          </div>
          {inWords(p.from) !== null && (
            <div className="kvrow">
              <dt>In</dt>
              <dd>{inWords(p.from)}</dd>
            </div>
          )}
        </dl>
        <div data-testid="admin-departed-pins-to">
          <SearchPick<PinRecipient>
            api={p.pick}
            id={`${titleId}-to`}
            label="Assign to"
            one="person"
            many="people"
            path={p.path}
            option={(r) => ({ key: r.id, name: r.name, sub: r.canRead ? canReadWords(p.from) : "", off: r.canRead ? "" : cannotWords(r) })}
            onPick={(r) => {
              setPerson(r);
              setErr("");
            }}
            // The list says a failed search itself, in its own place.
            onError={() => undefined}
          />
        </div>
        {person && (
          <p className="hint" data-testid="admin-departed-pins-chosen">
            To <b>{person.name}</b>.
          </p>
        )}
        {err && (
          <p className="err" role="alert">
            {err}
          </p>
        )}
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" aria-disabled={!person || busy ? true : undefined} onClick={() => void go()} data-testid="admin-departed-pins-assign">
          {person ? `Assign ${plural(p.from.pins, "pin", "pins")} to ${person.name}` : "Assign"}
        </button>
        <button ref={cancel} type="button" className="btn" onClick={p.onClose}>
          Cancel
        </button>
        <span className="hint">Every Admin and the person you choose are told, in the console and in podium-reporter.</span>
      </div>
    </Modal>
  );
}
