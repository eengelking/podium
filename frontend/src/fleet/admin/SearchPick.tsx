// Search to pick (#1390): a combobox whose list is Chat's autocomplete list (.ch-ac) under a form input. The server searches and
// sends the first few of what matches; an entry that cannot be picked is listed greyed, with the reason.
import { useEffect, useRef, useState, type KeyboardEvent, type MutableRefObject, type Ref } from "react";
import "../chat.css";
import { query, type AdminApi, type Picks } from "./adminApi";
import { failText } from "./useList";

export interface PickOption {
  key: number;
  name: string;
  sub: string;
  /** Why it cannot be picked; empty when it can. */
  off: string;
}

export function SearchPick<T>(props: {
  api: AdminApi;
  id: string;
  label: string;
  /** "group" or "person", and its plural. */
  one: string;
  many: string;
  /** The list route and its fixed parameters; the search is added as `q`. */
  path: string;
  params?: Record<string, string | number | undefined>;
  option: (row: T) => PickOption;
  onPick: (row: T) => void;
  onError: (e: unknown) => void;
  /** Why the field cannot be used; the field is disabled while set. */
  why?: string;
  /** A line for screen readers that replaces the count, such as what was just removed. */
  status?: string;
  inputRef?: Ref<HTMLInputElement>;
  /** Filled with a function that closes the open list, answering whether it was open: a dialog asks it before it takes Escape. */
  escapeRef?: MutableRefObject<(() => boolean) | null>;
}) {
  const { api, id, path } = props;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ q: string; total: number; rows: T[]; error?: string } | null>(null);
  const [at, setAt] = useState(0);
  const asked = useRef(0);
  const onError = useRef(props.onError);
  onError.current = props.onError;
  const params = JSON.stringify(props.params ?? {});

  useEffect(() => {
    if (!open) return;
    const mine = ++asked.current;
    const text = q.trim();
    api<Picks<T>>("GET", `${path}${query({ ...(JSON.parse(params) as Record<string, string | number>), q: text })}`).then(
      (r) => {
        if (mine !== asked.current) return;
        setFound({ q: text, total: r.total, rows: r.rows });
        setAt(0);
      },
      (e: unknown) => {
        if (mine !== asked.current) return;
        setFound({ q: text, total: 0, rows: [], error: failText(e) });
        onError.current(e);
      },
    );
  }, [api, path, params, open, q]);

  // The list's own box scrolls, so the option the arrow keys reach is brought into it (jsdom has no scrollIntoView).
  useEffect(() => {
    if (open) document.getElementById(`${id}-o${at}`)?.scrollIntoView?.({ block: "nearest" });
  }, [id, open, at, found]);

  const shown = open && found ? found.rows : [];
  const options = shown.map(props.option);
  const close = () => {
    setOpen(false);
    setFound(null);
    asked.current++;
  };
  if (props.escapeRef) {
    props.escapeRef.current = () => {
      if (!open) return false;
      close();
      return true;
    };
  }
  const pick = (i: number) => {
    const row = shown[i];
    if (row === undefined || options[i]!.off) return;
    setQ("");
    close();
    props.onPick(row);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (shown.length) setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + shown.length) % shown.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      // Not while a newer search is on its way: the rows on screen answer what was typed before.
      if (open && found?.q === q.trim()) pick(at);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") close();
  };

  const failed = open ? found?.error : undefined;
  let counted = "";
  if (open && found && !failed) counted = found.rows.length ? `Showing ${found.rows.length} of ${found.total} ${props.many}.` : `No ${props.one} matches.`;
  return (
    <div className="f mm-combo">
      <label htmlFor={id}>{props.label}</label>
      <div className="cr-wrap">
        <input
          id={id}
          ref={props.inputRef}
          className="field"
          type="text"
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={options.length ? `${id}-o${at}` : undefined}
          aria-describedby={props.why ? `${id}-why` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={`Search ${props.many} by name`}
          disabled={Boolean(props.why)}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onBlur={close}
          onKeyDown={onKeyDown}
        />
        <ul className="ch-ac" id={`${id}-list`} role="listbox" aria-label={props.many} hidden={!open || !found || Boolean(failed)} onMouseDown={(e) => e.preventDefault()}>
          {options.map((o, i) => (
            // Picked with the keyboard through the input (aria-activedescendant), so the option takes no key handler of its own.
            <li key={o.key} id={`${id}-o${i}`} role="option" aria-selected={i === at} aria-disabled={o.off ? true : undefined} onClick={() => pick(i)}>
              <span className="t">
                <b className="h">
                  <bdi>{o.name}</bdi>
                </b>
                <span className="r">{o.sub}</span>
                {o.off && <span className="off">{o.off}</span>}
              </span>
            </li>
          ))}
          {found &&
            !failed &&
            (options.length > 0 ? (
              <li className="ft" aria-hidden="true">
                <span>
                  Showing {options.length} of {found.total}
                  {found.total > options.length ? ". Type more to narrow." : ""}
                  <br />
                  Up and down to choose, Enter to pick, Esc to close
                </span>
              </li>
            ) : (
              <li className="ft" role="presentation">
                No {props.one} matches “{found.q}”.
              </li>
            ))}
        </ul>
        {failed && (
          // The list's box in its place, outside the listbox, which may hold only options.
          <div className="ch-ac" role="presentation" onMouseDown={(e) => e.preventDefault()}>
            <div className="err" role="alert">
              Could not search ({failed}). Type again to retry.
            </div>
          </div>
        )}
      </div>
      {props.why && (
        <span className="hint" id={`${id}-why`}>
          {props.why}
        </span>
      )}
      <div className="vh" role="status">
        {counted || props.status}
      </div>
    </div>
  );
}
