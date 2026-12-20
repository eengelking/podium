// The parts of the Inbox that change a copy before it is saved (#1676, mockup/podium-align-my-memories.html sections 19 and 20): the count under a field, the tag editor (a form field while the offer is edited, and a line with a dashed
// "+ Tag" that opens it in place), and the search to pick of projects the Save dialog asks. Every name and tag is a text node: a tag is another person's words until it is saved, and nothing here is markup.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import "./chat.css";
import { IconWarn, IconX } from "./components/Icons";
import { Tip } from "./components/Tip";

/** The limits of a memory's description, text and tags (SPEC 13.2), as the mockup counts them. */
export const DESC_MAX = 300;
export const BODY_MAX = 10000;
const TAGS_MAX = 10;
const TAG_MAX = 40;
const TAG_RULE = "Lowercase letters, digits and -, at most 40 characters";

const n = (v: number): string => v.toLocaleString("en-US");

/** The count under a field: a bar and "n of max characters", with "Near the limit" from 90 percent and "Over the limit" past it. */
export function Count({ len, max }: { len: number; max: number }) {
  const pct = Math.min(100, (len / max) * 100);
  const over = len > max;
  const near = !over && pct >= 90;
  return (
    <span className={`of-count${over ? " of-over" : near ? " of-near" : ""}`}>
      <i style={{ width: `${pct}%` }} aria-hidden="true" />
      {n(len)} of {n(max)} characters
      {over ? ". Over the limit" : near ? ". Near the limit" : ""}
    </span>
  );
}

/** A button with its tip: the note opens on hover and on focus, and the button names it. */
export function TipButton({ tip, children }: { tip: string; children: (describedBy: string) => ReactNode }) {
  return (
    <Tip bare className="mm-tipw" text={tip}>
      {children}
    </Tip>
  );
}

export interface TagCount {
  tag: string;
  count: number;
}

/** Checks one typed tag against the rules of SPEC 13.2: the tag, or the words that say what is wrong. */
function checkTag(raw: string, have: readonly string[]): { tag: string } | { error: string } {
  const t = raw.trim().replace(/^#+/, "").toLowerCase();
  const bad = [...new Set(t.replace(/[a-z0-9-]/g, ""))];
  if (bad.length > 0)
    return {
      error: `“${t}” has ${bad.map((c) => (c === " " ? "a space" : `“${c}”`)).join(" and ")}. A tag uses only a to z, 0 to 9 and -.`,
    };
  if (t.length > TAG_MAX)
    return {
      error: `That tag has ${t.length} characters. A tag is at most ${TAG_MAX}.`,
    };
  if (have.includes(t)) return { error: `${t} is already a tag here.` };
  if (have.length >= TAGS_MAX)
    return {
      error: `A memory holds at most ${TAGS_MAX} tags. Remove one to add another.`,
    };
  return { tag: t };
}

/**
 * The tag editor: the tags as chips with an X, a field that takes a tag with Space, comma or Enter, and the tags the person has used as suggestions. It holds no draft of its own: `tags` and `onChange` are the form's.
 */
export function TagEditor({ tags, onChange, used, label, autoFocus }: { tags: string[]; onChange: (tags: string[]) => void; used: readonly TagCount[]; label: string; autoFocus?: boolean }) {
  const id = useId();
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [focus, setFocus] = useState(Boolean(autoFocus));
  const [at, setAt] = useState(-1);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  const [said, setSaid] = useState("");
  const typed = text.trim().replace(/^#/, "").toLowerCase();
  const options = useMemo(() => {
    const found = used
      .filter((u) => !tags.includes(u.tag) && (!typed || u.tag.includes(typed)))
      .sort((a, b) => (typed ? Number(b.tag.startsWith(typed)) - Number(a.tag.startsWith(typed)) : 0) || b.count - a.count || a.tag.localeCompare(b.tag))
      .slice(0, 6)
      .map((u) => ({ tag: u.tag, count: u.count, isNew: false }));
    if (typed && /^[a-z0-9-]{1,40}$/.test(typed) && !used.some((u) => u.tag === typed) && !tags.includes(typed)) found.push({ tag: typed, count: 0, isNew: true });
    return found;
  }, [used, tags, typed]);
  const open = focus && options.length > 0;
  const add = (raw: string): boolean => {
    let next = tags;
    const left: string[] = [];
    let message = "";
    for (const part of raw.split(/[\s,]+/).filter(Boolean)) {
      const got = checkTag(part, next);
      if ("tag" in got) next = [...next, got.tag];
      else {
        message = got.error;
        left.push(part);
      }
    }
    if (next !== tags) {
      onChange(next);
      setSaid(`Added ${next.slice(tags.length).join(", ")}.`);
    }
    setErr(message);
    setText(left.join(" "));
    setAt(-1);
    return message === "";
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (options.length === 0) return;
      e.preventDefault();
      setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && at >= 0) add(options[at]!.tag);
      else if (text.trim()) add(text);
    } else if (e.key === "," || e.key === " ") {
      if (text.trim()) {
        e.preventDefault();
        add(text);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setFocus(false);
    } else if (e.key === "Backspace" && text === "" && tags.length > 0) {
      onChange(tags.slice(0, -1));
    }
  };
  const full = tags.length >= TAGS_MAX;
  return (
    <div className="mm-tags mm-form" data-testid="tag-editor">
      <div className={`mm-tagbox${err ? " mm-bad" : ""}`}>
        {tags.map((t) => (
          <span key={t} className="chip mm-tag mm-edit">
            {t}
            <button type="button" className="mm-tagx" aria-label={`Remove tag ${t}`} onClick={() => (onChange(tags.filter((x) => x !== t)), input.current?.focus())}>
              <IconX />
            </button>
          </span>
        ))}
        <input
          ref={input}
          className="mm-tagin"
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={`${id}-sug`}
          aria-activedescendant={open && at >= 0 ? `${id}-sug-${at}` : undefined}
          aria-describedby={`${id}-help${err ? ` ${id}-err` : ""}`}
          aria-invalid={err ? "true" : undefined}
          aria-label={`Tags for ${label}`}
          placeholder={tags.length > 0 ? "" : "Type a tag"}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          value={text}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onChange={(e) => (setText(e.target.value), setErr(""), setAt(-1))}
          onKeyDown={onKey}
        />
      </div>
      <ul className="of-sug mm-sug" role="listbox" id={`${id}-sug`} aria-label="Tags you have used" hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {options.map((o, k) => (
          // Chosen with the keyboard through the field (aria-activedescendant), so an option takes no key handler of its own.
          <li key={o.tag} id={`${id}-sug-${k}`} role="option" aria-selected={k === at} onClick={() => (add(o.tag), input.current?.focus())}>
            {o.isNew ? (
              <span>
                New tag <b>{o.tag}</b>
              </span>
            ) : (
              <>
                <span>{o.tag}</span>
                <span className="mm-sn">{o.count === 1 ? "1 memory" : `${n(o.count)} memories`}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {err && (
        <p className="mm-tagerr" id={`${id}-err`} role="alert">
          <IconWarn />
          {err}
        </p>
      )}
      <p className="hint mm-taghelp" id={`${id}-help`}>
        {full ? `${TAGS_MAX} of ${TAGS_MAX} tags, the most a memory holds. Remove one to add another.` : `Space, comma or Enter adds a tag. ${TAG_RULE}. ${tags.length} of ${TAGS_MAX}.`}
      </p>
      <span className="vh" role="status">
        {said}
      </span>
    </div>
  );
}

const PlusIcon = () => (
  <svg className="i" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d="M8 3.5v9M3.5 8h9" />
  </svg>
);

/**
 * The tags of an offer read, with a dashed "+ Tag" that changes the tags of the person's copy in place: it opens the editor with Save tags and Cancel, and `onSave` is told the new tags when they differ. With none, the button reads "Add a tag".
 */
export function TagLine({ tags, onSave, used, label }: { tags: string[]; onSave: (tags: string[]) => void; used: readonly TagCount[]; label: string }) {
  const [draft, setDraft] = useState<string[] | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const done = () => requestAnimationFrame(() => opener.current?.focus());
  if (draft !== null) {
    return (
      <div className="mm-tagline">
        <span className="mm-flabel">Tags</span>
        <div className="mm-tags mm-form">
          <TagEditor tags={draft} onChange={setDraft} used={used} label={label} autoFocus />
          <div className="row2 mm-tagacts">
            <button
              type="button"
              className="btn sm"
              data-testid="inbox-tags-save"
              onClick={() => {
                const changed = draft.join() !== tags.join();
                setDraft(null);
                if (changed) onSave(draft);
                done();
              }}
            >
              Save tags
            </button>
            <button type="button" className="btn sm" data-testid="inbox-tags-cancel" onClick={() => (setDraft(null), done())}>
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="mm-tagline" data-testid="inbox-tags">
      <span className="mm-flabel">Tags</span>
      <div className="mm-tags">
        {tags.map((t) => (
          <span key={t} className="chip mm-tag">
            {t}
          </span>
        ))}
        <button
          ref={opener}
          type="button"
          className="chip dashed mm-tagadd"
          data-testid="inbox-tags-open"
          aria-label={`${tags.length > 0 ? "Add or remove tags" : "Add a tag"} for ${label}`}
          onClick={() => setDraft([...tags])}
        >
          <PlusIcon />
          {tags.length > 0 ? <span className="mm-addw">Tag</span> : "Add a tag"}
        </button>
      </div>
    </div>
  );
}

export interface ProjectChoice {
  /** The project's id, or null for Global. */
  id: number | null;
  name: string;
  sub: string;
  /** Why it cannot be picked; empty when it can. */
  off: string;
}

/** The search to pick of projects the Save dialog asks: Chat's list under a form field, the offer's own project first, Global last and greyed with its reason when the memory is not a user or feedback one. */
export function ProjectPick({
  id,
  choices,
  value,
  onPick,
  escapeRef,
}: {
  id: string;
  choices: ProjectChoice[];
  value: number | null;
  onPick: (c: ProjectChoice) => void;
  /** Filled with a function that closes the open list, answering whether it was open: the dialog asks it before it takes Escape. */
  escapeRef: MutableRefObject<(() => boolean) | null>;
}) {
  const picked = choices.find((c) => c.id === value);
  const [q, setQ] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const typed = (q ?? "").trim().toLowerCase();
  const found = useMemo(
    () =>
      choices
        .filter((c) => c.name.toLowerCase().includes(typed))
        .sort((a, b) => Number(Boolean(a.off)) - Number(Boolean(b.off)) || (typed ? 0 : Number(b.id === value) - Number(a.id === value)) || a.name.localeCompare(b.name, "en", { numeric: true })),
    [choices, typed, value],
  );
  escapeRef.current = () => {
    if (!open) return false;
    setOpen(false);
    setQ(null);
    return true;
  };
  const choose = (c: ProjectChoice | undefined) => {
    if (!c || c.off) return;
    setQ(null);
    setOpen(false);
    onPick(c);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      if (found.length) setAt((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + found.length) % found.length);
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      choose(found[at]);
    }
  };
  const count = found.length ? `Showing ${found.length} of ${choices.length} places.` : `No project matches “${q ?? ""}”.`;
  return (
    <div className="f mm-combo">
      <label htmlFor={id}>Save to</label>
      <div className="cr-wrap">
        <input
          id={id}
          className="field"
          type="text"
          role="combobox"
          aria-expanded={open && found.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && found.length ? `${id}-o${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder="Search projects"
          value={q ?? picked?.name ?? ""}
          data-testid="save-to"
          onChange={(e) => (setQ(e.target.value), setOpen(true), setAt(0))}
          onClick={() => setOpen(true)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => (setOpen(false), setQ(null))}
          onKeyDown={onKey}
        />
        <ul className="ch-ac" id={`${id}-list`} role="listbox" aria-label="places" hidden={!open} onMouseDown={(e) => e.preventDefault()}>
          {found.map((c, i) => (
            // Chosen with the keyboard through the field (aria-activedescendant), so an option takes no key handler of its own.
            <li key={c.id ?? "global"} id={`${id}-o${i}`} role="option" aria-selected={i === at} aria-disabled={c.off ? true : undefined} onClick={() => choose(c)}>
              <span className="t">
                <b className="h">
                  <bdi>{c.name}</bdi>
                </b>
                {c.sub && <span className="r">{c.sub}</span>}
                {c.off && <span className="off">{c.off}</span>}
              </span>
            </li>
          ))}
          {found.length > 0 ? (
            <li className="ft" aria-hidden="true">
              <span>
                Showing {found.length} of {choices.length}
                <br />
                Up and down to choose, Enter to pick, Esc to close
              </span>
            </li>
          ) : (
            <li className="ft" role="presentation">
              No project matches “{q ?? ""}”.
            </li>
          )}
        </ul>
      </div>
      <div className="vh" role="status">
        {open ? count : picked ? `Picked ${picked.name}.` : ""}
      </div>
    </div>
  );
}
