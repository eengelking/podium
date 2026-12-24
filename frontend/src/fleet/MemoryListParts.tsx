// The parts of a project's list in My memories (#1674, mockup/podium-align-my-memories.html sections 8 to 11 and 15): the badges with their icons, the search to pick, the tags in place, the row's Actions menu and the
// strip of what needs the person in this project. The text of a memory is drawn as text.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { MenuGroup, RowMenu } from "./admin/RowMenu";
import { IconCheck, IconClock } from "./components/Icons";
import { hashOf, StateBadge } from "./memoriesView";
import { type StateWord } from "./memoryListModel";
import { offersApi, reviewApi, syncApi, type MemoryListRow, type OffersApi, type ReviewApi, type SyncApi } from "./respondApi";
import { useLive, refusalOf } from "./memoriesView";

const Icon = ({ d }: { d: string }) => (
  <svg className="i" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
    <path d={d} />
  </svg>
);
const IconPlus = () => <Icon d="M8 3.5v9M3.5 8h9" />;
const IconOwn = () => <Icon d="M8 5.5m-2.8 0a2.8 2.8 0 1 0 5.6 0a2.8 2.8 0 1 0 -5.6 0M3 14c.5-5 9.5-5 10 0" />;
const IconShared = () => <Icon d="M5.5 6m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0 -5 0M11 7m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M1.5 13c.5-4 7.5-4 8 0M10 11c1.5-1.5 4-.5 4.5 1.5" />;

/** The Scope cell: an icon and a word, "Personal", "Project memory" or, on Global, "Global". */
export function ListScopeBadge({ kind, global }: { kind: MemoryListRow["kind"]; global: boolean }): ReactNode {
  if (kind === "project")
    return (
      <span className="badge">
        <IconShared />
        Project memory
      </span>
    );
  return (
    <span className="badge">
      <IconOwn />
      {global ? "Global" : "Personal"}
    </span>
  );
}

/** The State cell: a shape and a word, and "Active" plain with no colour and no dot. A flag and a conflict are the page's own badges. */
export function ListStateBadge({ word, row }: { word: StateWord; row: MemoryListRow }): ReactNode {
  if (word === "Checked")
    return (
      <span className="badge ok">
        <IconCheck />
        Checked
      </span>
    );
  if (word === "Change waiting")
    return (
      <span className="badge soon">
        <IconClock />
        Change waiting
      </span>
    );
  if (word === "Conflict" || word === "Flagged") return <StateBadge state={row.state} flaggers={row.flaggers} hidden={row.hidden} conflict={word === "Conflict"} />;
  return <span className="badge off">Active</span>;
}

export interface PickItem {
  value: string;
  name: string;
  sub?: string;
  /** A first entry that is not counted, such as "All tags". */
  pin?: boolean;
}

/** The most entries one list shows. */
const PICK_CAP = 8;

/**
 * A search to pick over a list the page already has (the board's section 10, Chat's suggestion list under a form field): type to narrow, Up and Down choose, Enter picks, Esc closes, and the foot says how many are
 * shown. `shown` is the word the closed field holds (what is picked).
 */
export function PickBox({ id, label, placeholder, one, many, items, shown, value, none, onPick, disabled, hideLabel }: { id: string; label: string; placeholder: string; one: string; many: string; items: PickItem[]; shown: string; value: string; none: (typed: string) => string; onPick: (value: string) => void; disabled?: boolean; hideLabel?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const text = typed ?? "";
  const q = text.trim().toLowerCase();
  const found = useMemo(() => items.filter((x) => x.name.toLowerCase().includes(q)), [items, q]);
  const list = found.slice(0, PICK_CAP);
  const real = found.filter((x) => !x.pin);
  const realShown = list.filter((x) => !x.pin).length;
  const close = () => {
    setOpen(false);
    setTyped(null);
  };
  const pick = (i: number) => {
    const row = list[i];
    if (!row) return;
    close();
    onPick(row.value);
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return (setOpen(true), setAt(Math.max(0, list.findIndex((x) => x.value === value))));
      if (list.length) setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open) pick(at);
      else setOpen(true);
    } else if (e.key === "Escape") {
      if (open || typed !== null) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
    } else if (e.key === "Tab") close();
  };
  return (
    <div className="f mm-combo">
      <label htmlFor={id} className={hideLabel ? "vh" : undefined}>
        {label}
      </label>
      <div className="cr-wrap">
        <input
          id={id}
          className="field"
          type="text"
          role="combobox"
          aria-expanded={open && list.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && list.length > 0 ? `${id}-o${at}` : undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          disabled={disabled}
          value={typed ?? shown}
          onChange={(e) => (setTyped(e.target.value), setOpen(true), setAt(0))}
          onFocus={(e) => e.currentTarget.select()}
          onClick={() => (setOpen(true), setAt(Math.max(0, list.findIndex((x) => x.value === value))))}
          onBlur={close}
          onKeyDown={key}
        />
        <ul className="ch-ac" id={`${id}-list`} role="listbox" aria-label={many} hidden={!open} onMouseDown={(e) => e.preventDefault()}>
          {list.map((x, i) => (
            <li key={x.value} id={`${id}-o${i}`} role="option" aria-selected={i === at} onClick={() => pick(i)}>
              <span className="t">
                <b className="h">
                  <bdi>{x.name}</bdi>
                </b>
                {x.sub && <span className="r">{x.sub}</span>}
              </span>
            </li>
          ))}
          {list.length > 0 ? (
            <li className="ft" aria-hidden="true">
              <span>
                Showing {realShown} of {real.length}
                {real.length > realShown ? ". Type more to narrow." : ""}
                <br />
                Up and down to choose, Enter to pick, Esc to close
              </span>
            </li>
          ) : (
            <li className="ft" role="presentation">
              {none(text.trim())}
            </li>
          )}
        </ul>
      </div>
      <div className="vh" role="status">
        {open ? (list.length ? `Showing ${realShown} of ${real.length} ${real.length === 1 ? one : many}.` : none(text.trim())) : ""}
      </div>
    </div>
  );
}

const TAG_RULE = "Lowercase letters, digits and -, at most 40 characters";
export const TAGS_MAX = 10;
const TAG_MAX = 40;

/** Why a typed tag is not allowed, in the board's words, or null and the tag as it will be kept. */
function tagProblem(raw: string, draft: readonly string[]): { tag: string; error: null } | { tag: null; error: string } {
  const t = raw.trim().replace(/^#+/, "").toLowerCase();
  if (t === "") return { tag: null, error: "" };
  const bad = [...new Set(t.replace(/[a-z0-9-]/g, ""))];
  if (bad.length > 0) return { tag: null, error: `“${t}” has ${bad.map((c) => (c === " " ? "a space" : `“${c}”`)).join(" and ")}. A tag uses only a to z, 0 to 9 and -.` };
  if (t.length > TAG_MAX) return { tag: null, error: `That tag has ${t.length} characters. A tag is at most ${TAG_MAX}.` };
  if (draft.includes(t)) return { tag: null, error: `${t} is already a tag here.` };
  if (draft.length >= TAGS_MAX) return { tag: null, error: `A memory holds at most ${TAGS_MAX} tags. Remove one to add another.` };
  return { tag: t, error: null };
}

const IconXSmall = () => (
  <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
    <path d="M2 2l8 8M10 2l-8 8" />
  </svg>
);

/**
 * A memory's tags (the board's section 15, one component everywhere): in view mode each tag is a button that lists the memories that have it, and the dashed + Tag or the space after the last chip opens the editor
 * in place. In edit mode: chips with an X, a field, suggestions with how many memories each tag has, and Save tags and Cancel. `form` is the editor always open, saved with its form.
 */
export function TagField({ ctx, tags, label, canEdit, counts, hit, onFilter, onSave, form, onChange, need }: { ctx: string; tags: string[]; label: string; canEdit: boolean; counts: ReadonlyMap<string, number>; hit?: (tag: string) => boolean; onFilter?: (tag: string) => void; onSave?: (tags: string[]) => Promise<void>; form?: boolean; onChange?: (tags: string[]) => void; need?: boolean }) {
  const id = useId().replace(/:/g, "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string[]>(tags);
  const [text, setText] = useState("");
  const [err, setErr] = useState("");
  const [at, setAt] = useState(-1);
  const [focus, setFocus] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const addBtn = useRef<HTMLButtonElement>(null);
  const on = form === true || editing;
  const have = form === true ? tags : draft;
  const setHave = (next: string[]) => (form === true ? onChange?.(next) : setDraft(next));

  useEffect(() => {
    if (editing) input.current?.focus();
  }, [editing]);

  const typed = text.trim().replace(/^#/, "").toLowerCase();
  const suggestions = useMemo(() => {
    const out = [...counts]
      .filter(([t]) => !have.includes(t) && (typed === "" || t.includes(typed)))
      .sort((a, b) => (typed ? Number(b[0].startsWith(typed)) - Number(a[0].startsWith(typed)) : 0) || b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([t, c]) => ({ t, c, isNew: false }));
    if (typed && /^[a-z0-9-]{1,40}$/.test(typed) && !counts.has(typed) && !have.includes(typed)) out.push({ t: typed, c: 0, isNew: true });
    return out;
  }, [counts, have, typed]);
  const open = on && focus && suggestions.length > 0;

  const addText = (raw: string): boolean => {
    let next = have;
    const left: string[] = [];
    let bad = "";
    for (const part of raw.split(/[\s,]+/).filter(Boolean)) {
      const r = tagProblem(part, next);
      if (r.tag !== null) next = [...next, r.tag];
      else if (r.error) {
        bad ||= r.error;
        left.push(part);
      }
    }
    setHave(next);
    setText(left.join(" "));
    setErr(bad);
    setAt(-1);
    return bad === "";
  };
  const start = () => {
    setDraft(tags);
    setText("");
    setErr("");
    setAt(-1);
    setEditing(true);
  };
  const cancel = () => {
    setEditing(false);
    setText("");
    setErr("");
    setTimeout(() => addBtn.current?.focus(), 0);
  };
  const save = async () => {
    if (busy) return;
    let next = draft;
    if (text.trim()) {
      let bad = "";
      for (const part of text.split(/[\s,]+/).filter(Boolean)) {
        const r = tagProblem(part, next);
        if (r.tag !== null) next = [...next, r.tag];
        else bad ||= r.error;
      }
      if (bad) {
        setErr(bad);
        return;
      }
    }
    if (next.join() === tags.join()) return cancel();
    setBusy(true);
    try {
      await onSave?.(next);
      setEditing(false);
      setText("");
      setErr("");
      setTimeout(() => addBtn.current?.focus(), 0);
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const key = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (suggestions.length === 0) return;
      e.preventDefault();
      setAt((n) => (n + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter" || e.key === "," || e.key === " ") {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      if (at >= 0 && suggestions[at]) return void addText(suggestions[at]!.t);
      if (text.trim()) addText(text);
      else if (e.key === "Enter" && form !== true) void save();
    } else if (e.key === "Backspace" && text === "" && have.length > 0) {
      setHave(have.slice(0, -1));
    } else if (e.key === "Escape") {
      if (text !== "" || err !== "") {
        e.preventDefault();
        e.stopPropagation();
        setText("");
        setErr("");
        setAt(-1);
      } else if (form !== true) {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    }
  };

  if (!on) {
    return (
      <div className="mm-tags" data-tf={ctx}>
        {tags.map((t) => {
          // With nothing to filter, a chip is text and not a control.
          if (!onFilter)
            return (
              <span key={t} className="chip mm-tag">
                {t}
              </span>
            );
          const hot = hit?.(t) === true;
          return (
            <button key={t} type="button" className={`chip mm-tag${hot ? " mm-on" : ""}`} aria-label={`Show memories tagged ${t}${hot ? ", matches your search" : ""}`} onClick={() => onFilter(t)}>
              {t}
              {hot && <span className="vh"> (matches your search)</span>}
            </button>
          );
        })}
        {tags.length === 0 && !canEdit && <span className="muted mm-notags">No tags</span>}
        {canEdit && (
          <button ref={addBtn} type="button" className="chip dashed mm-tagadd" aria-label={`${tags.length ? "Tag: add or remove tags" : "Add a tag"} for ${label}`} onClick={start}>
            <IconPlus />
            {tags.length ? <span className="mm-addw">Tag</span> : "Add a tag"}
          </button>
        )}
        {need && tags.length === 0 && <span className="mm-need">Needs a tag</span>}
        {canEdit && <button type="button" className="mm-tagrest" aria-hidden="true" tabIndex={-1} onClick={start} />}
      </div>
    );
  }
  const full = have.length >= TAGS_MAX;
  return (
    <div className={`mm-tags${form ? " mm-form" : ""}`} data-tf={ctx}>
      <div className={`mm-tagbox${err ? " mm-bad" : ""}`}>
        {have.map((t) => (
          <span key={t} className="chip mm-tag mm-edit">
            {t}
            <button type="button" className="mm-tagx" aria-label={`Remove tag ${t}`} onClick={() => setHave(have.filter((x) => x !== t))}>
              <IconXSmall />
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
          aria-controls={`sug-${id}`}
          aria-activedescendant={open && at >= 0 ? `sug-${id}-${at}` : undefined}
          aria-describedby={`help-${id}${err ? ` err-${id}` : ""}`}
          aria-invalid={err !== ""}
          aria-label={`Tags for ${label}`}
          placeholder={have.length ? "" : "Type a tag"}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          value={text}
          onChange={(e) => (setText(e.target.value), setAt(-1))}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onKeyDown={key}
        />
      </div>
      <ul className="mm-sug" role="listbox" id={`sug-${id}`} aria-label="Tags you have used" hidden={!open} onMouseDown={(e) => e.preventDefault()}>
        {suggestions.map((s, k) => (
          <li key={s.t} id={`sug-${id}-${k}`} role="option" aria-selected={k === at} onClick={() => addText(s.t)}>
            {s.isNew ? (
              <>
                New tag <b>{s.t}</b>
              </>
            ) : (
              <>
                <span>{s.t}</span>
                <span className="mm-sn">
                  {s.c} {s.c === 1 ? "memory" : "memories"}
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      {err && (
        <p className="mm-tagerr" id={`err-${id}`} role="alert">
          {err}
        </p>
      )}
      <p className="hint mm-taghelp" id={`help-${id}`}>
        {full ? `${TAGS_MAX} of ${TAGS_MAX} tags, the most a memory holds. Remove one to add another.` : `Space, comma or Enter adds a tag. ${TAG_RULE}. ${have.length} of ${TAGS_MAX}.`}
      </p>
      {form !== true && (
        <div className="row2 mm-tagacts">
          <button type="button" className="btn sm" disabled={busy} onClick={() => void save()}>
            Save tags
          </button>
          <button type="button" className="btn sm" onClick={cancel}>
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

/** The row's Actions: the board's menu for a memory of yours and for another person's, grouped, with the destructive item in the critical tone. */
export function rowMenuGroups(m: { own: boolean; pinned: boolean; global: boolean; project: boolean; myFlag?: boolean }): MenuGroup[] {
  const vote: MenuGroup = { heading: "Your vote", items: [{ label: "Vote up", act: "up" }, { label: "Vote down…", act: "down" }] };
  if (m.own) {
    const mine = [{ label: "Open", act: "open" }, { label: "Edit", act: "edit" }];
    // A project memory is shared already, and the server refuses to pin or check one: a maintainer changes it, and Delete asks the maintainers.
    if (!m.project) {
      mine.push({ label: m.pinned ? "Unpin" : "Pin", act: "pin" }, { label: "Mark as checked", act: "check" });
      if (!m.global) mine.push({ label: "Share…", act: "share" });
    }
    return [{ heading: "This memory", items: mine }, vote, { heading: "Remove", items: [{ label: "Delete…", act: "delete", danger: true }] }];
  }
  return [{ heading: "This memory", items: [{ label: "Open", act: "open" }, { label: "Copy to my memories", act: "copy" }] }, vote, { heading: "Report", items: [m.myFlag ? { label: "Clear my flag…", act: "unflag" } : { label: "Flag…", act: "flag", danger: true }] }];
}

export function RowActions({ name, groups, onChoose }: { name: string; groups: MenuGroup[]; onChoose: (act: string) => void }) {
  return <RowMenu label={`Actions for ${name}`} groups={groups} onChoose={onChoose} />;
}

type NeedKey = "waiting" | "inbox" | "conflicts" | "import" | "paused" | "review";
interface Need {
  key: NeedKey;
  n: number;
}

/** What waits on the person in this project: requests to decide, offers in the Inbox, conflicts, an import, paused syncs and review proposals. A count that cannot be read is left out, and the page for it says why. */
export function useNeeds({ projectId, memoryIds, pending, rev, sync = syncApi, offers = offersApi, review = reviewApi }: { projectId: number | null; memoryIds: ReadonlySet<string>; pending: number; rev: number; sync?: SyncApi; offers?: OffersApi; review?: ReviewApi }): Need[] {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const idsKey = [...memoryIds].join(",");
  useLive(
    rev,
    async () => {
      if (projectId === null) return;
      const next: Record<string, number> = {};
      const asked = await Promise.allSettled([sync.conflicts(), sync.waiting(), sync.folders(), offers.inbox(1, 100), review.proposals("open", 1, 100)]);
      const [conflicts, imports, folders, inbox, proposals] = asked;
      if (conflicts.status === "fulfilled") next.conflicts = conflicts.value.conflicts.filter((c) => memoryIds.has(c.memoryId)).length;
      const here = new Set(folders.status === "fulfilled" ? folders.value.folders.filter((f) => f.projectId === projectId).map((f) => `${f.reporterKey}|${f.folderId}`) : []);
      if (imports.status === "fulfilled") {
        const mine = imports.value.uploads.filter((u) => here.has(`${u.reporterKey}|${u.folderId}`));
        // An import that was applied waits for its machine, not for the person.
        next.import = mine.some((u) => u.kind === "import" && !u.applied) ? 1 : 0;
        next.paused = mine.filter((u) => u.kind === "pause").length;
      }
      if (inbox.status === "fulfilled") next.inbox = inbox.value.rows.filter((o) => o.projectId === projectId).length;
      if (proposals.status === "fulfilled") next.review = proposals.value.rows.filter((p) => p.projectId === projectId).length;
      setCounts(next);
    },
    `${projectId}|${idsKey}`,
  );
  const all: Need[] = [{ key: "waiting", n: pending }, ...(["inbox", "conflicts", "import", "paused", "review"] as const).map((key) => ({ key, n: counts[key] ?? 0 }))];
  return all.filter((x) => x.n > 0);
}

const NEED_WORDS: Record<NeedKey, (n: number) => string> = {
  waiting: (n) => `${n} ${n === 1 ? "request" : "requests"} to decide`,
  inbox: (n) => `${n} ${n === 1 ? "offer" : "offers"} in your Inbox`,
  conflicts: (n) => `${n} ${n === 1 ? "conflict" : "conflicts"} to resolve`,
  import: () => "An import to check",
  paused: (n) => `${n} paused ${n === 1 ? "sync" : "syncs"}`,
  review: (n) => `${n} review ${n === 1 ? "proposal" : "proposals"}`,
};

const NEED_VIEW = (key: NeedKey, projectId: number): string =>
  hashOf(key === "waiting" ? { view: "requests", id: projectId } : key === "inbox" ? { view: "inbox" } : key === "conflicts" ? { view: "conflicts" } : key === "import" ? { view: "import" } : key === "paused" ? { view: "paused" } : { view: "review" });

/** "Needs you in <project>": one button for each kind of thing that waits, and nothing at all when nothing does. */
export function NeedsStrip({ projectId, name, needs }: { projectId: number; name: string; needs: Need[] }): ReactNode {
  if (needs.length === 0) return null;
  return (
    <div className="panel mm-needs" role="region" aria-labelledby="needs-h">
      <h2 id="needs-h">Needs you in {name}</h2>
      <div className="row2">
        {needs.map((x) => (
          <a key={x.key} className="btn sm" href={NEED_VIEW(x.key, projectId)}>
            {NEED_WORDS[x.key](x.n)}
          </a>
        ))}
      </div>
    </div>
  );
}
