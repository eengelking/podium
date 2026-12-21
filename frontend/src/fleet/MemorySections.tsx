// The sections of a memory's page (#1675, mockup/podium-align-my-memories.html memory(), editForm(), resources(), linkForm() and the memory's Log): the character count, the edit form, Resources, Linked memories, History,
// Details and Log. The text of a memory is data: it is drawn through `Md` and as text nodes, never as markup.
import { useRef, useState, type ReactNode } from "react";
import { Pager } from "./admin/Pager";
import { Panel, Section } from "./admin/Page";
import { IconWarn } from "./components/Icons";
import { Modal } from "./components/Modal";
import { dayOf, hashOf } from "./memoriesView";
import { PickBox, TagField } from "./MemoryListParts";
import { Md, type LinkTargets } from "./MemoryText";
import { labelOf, whoOf } from "./MemoryVersions";
import { whenOf } from "./recordLines";
import type { MemoryDetail, MemoryLogEntry, MemoryLogPage } from "./respondApi";

/** What the server holds a memory to: the title, the description, the text, a resource's text, the resources and the tags. */
export const LIMIT = { body: 10_000, name: 120, desc: 300, res: 10, resBody: 8_000 };
const nf = (n: number): string => n.toLocaleString("en-US");

/** The count under a field: a bar, "n of max characters", and when it is near or over the limit, that. */
export function Count({ len, max, what = "characters" }: { len: number; max: number; what?: string }) {
  const pct = Math.min(100, (len / max) * 100);
  const over = len > max;
  const near = !over && pct >= 90;
  return (
    <span className={`mm-cnt${over ? " mm-over" : near ? " mm-near" : ""}`}>
      <i style={{ ["--w" as string]: `${pct}%` }} aria-hidden="true" />
      {nf(len)} of {nf(max)} {what}
      {over ? ". Over the limit" : near ? ". Near the limit" : ""}
    </span>
  );
}

/** The count of a reason that must be 10 to 500 characters: under 10 it says how many more are needed. */
export function ReasonCount({ len, min = 10, max = 500 }: { len: number; min?: number; max?: number }) {
  if (len >= min) return <Count len={len} max={max} />;
  return (
    <span className="mm-cnt mm-over">
      <span>
        {nf(len)} {len === 1 ? "character" : "characters"}, {min - len} more needed ({min} to {max})
      </span>
    </span>
  );
}

export function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="kvrow">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

const Failed = ({ id, text }: { id: string; text?: string }) =>
  text ? (
    <p className="mm-ferr" id={id} role="alert">
      <IconWarn />
      {text}
    </p>
  ) : null;

export interface EditState {
  name: string;
  description: string;
  type: string;
  body: string;
  tags: string[];
  err: Partial<Record<"name" | "description" | "body", string>>;
}

/** What is wrong with a form before it is sent: the board's three checks, in its words. */
export function checkEdit(f: Pick<EditState, "name" | "description" | "body">): EditState["err"] {
  const err: EditState["err"] = {};
  if (!f.name.trim()) err.name = "Give the memory a title.";
  else if (f.name.length > LIMIT.name) err.name = `The title has ${nf(f.name.length)} characters. The most is ${LIMIT.name}.`;
  if (f.description.length > LIMIT.desc) err.description = `The description has ${nf(f.description.length)} characters. The most is ${LIMIT.desc}.`;
  if (!f.body.trim()) err.body = "Write the text.";
  else if (f.body.length > LIMIT.body) err.body = `The text has ${nf(f.body.length)} characters. The most is ${nf(LIMIT.body)}.`;
  return err;
}

/** Edit in place: Title, Description and Text with their counts, the type, and the tag editor; the buttons are the caller's, under the panel. */
export function EditForm({ f, set, types, counts, hint, onSubmit, fields }: { f: EditState; set: (f: EditState) => void; types: readonly string[]; counts: ReadonlyMap<string, number>; hint: string; onSubmit: () => void; fields: { focus: { current: HTMLInputElement | null } } }) {
  const e = f.err;
  return (
    <form
      className="mm-pad mm-form"
      aria-label="Edit this memory"
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        onSubmit();
      }}
    >
      <div className="f">
        <label htmlFor="e-name">Title</label>
        <input id="e-name" ref={fields.focus} className="field mono" value={f.name} aria-describedby={`h-name${e.name ? " err-name" : ""}`} aria-invalid={Boolean(e.name)} onChange={(ev) => set({ ...f, name: ev.target.value, err: { ...e, name: undefined } })} />
        <span className="hint" id="h-name">
          The file name in a local memory folder, without .md. <Count len={f.name.length} max={LIMIT.name} />
        </span>
        <Failed id="err-name" text={e.name} />
      </div>
      <div className="f mm-gap">
        <label htmlFor="e-desc">Description</label>
        <input id="e-desc" className="field" value={f.description} aria-describedby={`h-desc${e.description ? " err-desc" : ""}`} aria-invalid={Boolean(e.description)} onChange={(ev) => set({ ...f, description: ev.target.value, err: { ...e, description: undefined } })} />
        <span className="hint" id="h-desc">
          What a search shows. Say when the memory applies. <Count len={f.description.length} max={LIMIT.desc} />
        </span>
        <Failed id="err-desc" text={e.description} />
      </div>
      <div className="f mm-gap">
        <label htmlFor="e-type">Type</label>
        <select id="e-type" className="field mm-short" value={f.type} onChange={(ev) => set({ ...f, type: ev.target.value })}>
          {types.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
      </div>
      <div className="f mm-gap">
        <span className="mm-flabel" id="l-tags">
          Tags
        </span>
        <TagField ctx="edit" tags={f.tags} label="this memory" canEdit form counts={counts} onChange={(tags) => set({ ...f, tags })} />
      </div>
      <div className="f mm-gap">
        <label htmlFor="e-body">Text</label>
        <textarea id="e-body" className="field mm-tall" value={f.body} aria-describedby={`h-body${e.body ? " err-body" : ""}`} aria-invalid={Boolean(e.body)} onChange={(ev) => set({ ...f, body: ev.target.value, err: { ...e, body: undefined } })} />
        <span className="hint" id="h-body">
          Markdown. Write [[title]] to link another memory: it is saved by the memory's ID, so a rename does not break it. <Count len={f.body.length} max={LIMIT.body} />
        </span>
        <Failed id="err-body" text={e.body} />
      </div>
      <p className="hint">{hint}</p>
    </form>
  );
}

type Resource = MemoryDetail["memory"]["resources"][number];
interface ResForm {
  id: string | null;
  name: string;
  description: string;
  content: string;
  err: Partial<Record<"name" | "content", string>>;
}

/** Resources: a list with Open or Hide, Edit and Delete…, and a form to add one. Every change is a new version of the memory, sent by `save` as the whole list. */
export function ResourcesSection({ resources, canEdit, targets, save }: { resources: Resource[]; canEdit: boolean; targets: LinkTargets; save: (next: Resource[], said: { title: string; text: string }) => Promise<void> }) {
  const [form, setForm] = useState<ResForm | null>(null);
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState<Resource | null>(null);
  const [busy, setBusy] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const edit = (r: Resource | null) => setForm({ id: r?.id ?? null, name: r?.name ?? "", description: r?.description ?? "", content: r?.content ?? "", err: {} });
  const send = async () => {
    if (!form) return;
    const err: ResForm["err"] = {};
    if (!form.name.trim()) err.name = "Give the resource a name.";
    else if (!/^[\w.-]+$/.test(form.name)) err.name = "Use letters, digits, ., _ and - in a name.";
    else if (resources.some((r) => r.name === form.name && r.id !== form.id)) err.name = "This memory already has a resource with that name.";
    if (form.content.length > LIMIT.resBody) err.content = `The content has ${nf(form.content.length)} characters. The most is ${nf(LIMIT.resBody)}.`;
    else if (!form.content.trim()) err.content = "Write the content.";
    if (err.name || err.content) return setForm({ ...form, err });
    setBusy(true);
    try {
      const next = form.id ? resources.map((r) => (r.id === form.id ? { ...r, name: form.name, description: form.description, content: form.content } : r)) : [...resources, { id: "", name: form.name, description: form.description, content: form.content }];
      await save(next, { title: form.id ? "Resource saved" : "Resource added", text: `${form.name}. That is a new version of the memory.` });
      setForm(null);
    } finally {
      setBusy(false);
    }
  };
  const drop = async (r: Resource) => {
    setBusy(true);
    try {
      await save(
        resources.filter((x) => x.id !== r.id),
        { title: "Resource deleted", text: `${r.name} is still in the earlier version in History.` },
      );
      setAsking(null);
    } finally {
      setBusy(false);
    }
  };
  const can = canEdit && form === null;
  const adding = form !== null && form.id === null;
  const formView = (
    <div className="mm-rform" role="group" aria-label={form?.id ? "Edit the resource" : "Add a resource"}>
      <div className="f">
        <label htmlFor="r-name">Name</label>
        <input id="r-name" className="field mono" value={form?.name ?? ""} aria-invalid={Boolean(form?.err.name)} aria-describedby={`h-rname${form?.err.name ? " err-rname" : ""}`} onChange={(e) => form && setForm({ ...form, name: e.target.value, err: { ...form.err, name: undefined } })} />
        <span className="hint" id="h-rname">
          Unique in this memory. <Count len={form?.name.length ?? 0} max={LIMIT.name} />
        </span>
        <Failed id="err-rname" text={form?.err.name} />
      </div>
      <div className="f mm-gap">
        <label htmlFor="r-desc">Description</label>
        <input id="r-desc" className="field" value={form?.description ?? ""} aria-describedby="h-rdesc" onChange={(e) => form && setForm({ ...form, description: e.target.value })} />
        <span className="hint" id="h-rdesc">
          One line that tells an agent when to open it. <Count len={form?.description.length ?? 0} max={LIMIT.desc} />
        </span>
      </div>
      <div className="f mm-gap">
        <label htmlFor="r-body">Content</label>
        <textarea id="r-body" className="field mm-mid" value={form?.content ?? ""} aria-invalid={Boolean(form?.err.content)} aria-describedby={`h-rbody${form?.err.content ? " err-rbody" : ""}`} onChange={(e) => form && setForm({ ...form, content: e.target.value, err: { ...form.err, content: undefined } })} />
        <span className="hint" id="h-rbody">
          <Count len={form?.content.length ?? 0} max={LIMIT.resBody} />
        </span>
        <Failed id="err-rbody" text={form?.err.content} />
      </div>
      <div className="row2 mm-gap">
        <button type="button" className="btn" disabled={busy} onClick={() => void send()}>
          {form?.id ? "Save resource" : "Add resource"}
        </button>
        <button type="button" className="btn" onClick={() => setForm(null)}>
          Cancel
        </button>
      </div>
      <p className="hint">Saving makes a new version of the memory.</p>
    </div>
  );
  return (
    <Section
      id="sec-res"
      title="Resources"
      help={`${resources.length} of ${LIMIT.res}. Longer references an agent opens only when it needs them.`}
      tools={
        canEdit && resources.length < LIMIT.res && !adding ? (
          <button type="button" className="btn sm" onClick={() => edit(null)}>
            <span aria-hidden="true">+ </span>Add a resource
          </button>
        ) : undefined
      }
    >
      <Panel>
        {resources.length === 0 && !adding ? (
          <p className="hint mm-pad">No resources. A resource holds what an agent needs only sometimes, such as a checklist, a long example or a command list, so the memory itself stays short.</p>
        ) : (
          <ul className="mm-rows">
            {resources.map((r) => {
              const open = opened.has(r.id);
              const editing = form?.id === r.id;
              return (
                <li key={r.id} className="mm-res">
                  <div className="mm-rmain">
                    <b className="mm-rname">{r.name}</b>
                    <span className="sub">{r.description}</span>
                    <span className="hint">
                      {nf(r.content.length)} of {nf(LIMIT.resBody)} characters
                    </span>
                  </div>
                  <span className="row2">
                    <button type="button" className="btn sm" aria-expanded={open} aria-controls={`rb-${r.id}`} onClick={() => setOpened((s) => new Set(open ? [...s].filter((x) => x !== r.id) : [...s, r.id]))}>
                      {open ? "Hide" : "Open"}
                    </button>
                    {can && (
                      <>
                        <button type="button" className="btn sm" aria-label={`Edit ${r.name}`} onClick={() => edit(r)}>
                          Edit
                        </button>
                        <button type="button" className="btn sm bad" aria-label={`Delete ${r.name}`} aria-haspopup="dialog" onClick={(e) => ((opener.current = e.currentTarget), setAsking(r))}>
                          Delete…
                        </button>
                      </>
                    )}
                  </span>
                  {open && !editing && (
                    <div className="mm-rbody mm-body" id={`rb-${r.id}`}>
                      <Md text={r.content} targets={targets} />
                    </div>
                  )}
                  {editing && formView}
                </li>
              );
            })}
            {adding && <li className="mm-res">{formView}</li>}
          </ul>
        )}
      </Panel>
      {asking && (
        <Modal titleId="rd-title" title={`Delete the resource ${asking.name}?`} role="alertdialog" describedBy="rd-desc" className="sm mm-form" wrapClass="adminv" onClose={() => (setAsking(null), opener.current?.focus())}>
          <div className="sbody">
            <div className="callout mm-ask" id="rd-desc">
              <IconWarn className="wicon" />
              <p>It is removed in a new version of the memory. The earlier version keeps it, so you can restore it from History.</p>
            </div>
          </div>
          <div className="sfoot">
            <button type="button" className="btn bad" disabled={busy} onClick={() => void drop(asking)}>
              Delete resource
            </button>
            <button type="button" className="btn" onClick={() => (setAsking(null), opener.current?.focus())}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

type LinkRow = MemoryDetail["links"][number];

/** Linked memories: the rows with Remove, and "+ Link a memory" with a search to pick over the project's other memories and the kind of link. */
export function LinkedSection({ links, canEdit, candidates, add, remove }: { links: LinkRow[]; canEdit: boolean; candidates: { id: string; name: string; sub: string }[]; add: (to: string, kind: "related" | "supersedes") => Promise<void>; remove: (l: LinkRow) => Promise<void> }) {
  const [form, setForm] = useState<{ to: string; kind: "related" | "supersedes" } | null>(null);
  const [busy, setBusy] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const linked = new Set(links.map((l) => l.memoryId));
  const items = candidates.filter((c) => !linked.has(c.id));
  const to = items.find((c) => c.id === form?.to);
  const run = async (what: () => Promise<void>) => {
    setBusy(true);
    try {
      await what();
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section id="sec-links" title="Linked memories">
      <Panel>
        {links.length > 0 ? (
          <ul className="mm-rows">
            {links.map((l) => (
              <li key={l.id}>
                <div>
                  <a className="mm-open" href={hashOf({ view: "memory", id: l.memoryId })}>
                    {l.name}
                  </a>
                  <span className="sub">{l.kind === "supersedes" ? (l.direction === "to" ? "This memory replaces it" : "It replaces this memory") : "Related"}</span>
                </div>
                {canEdit && l.direction === "to" && (
                  <button type="button" className="btn sm" disabled={busy} aria-label={`Remove the link to ${l.name}`} onClick={() => void run(() => remove(l)).then(() => addBtn.current?.focus())}>
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="hint mm-pad">No links. Write [[title]] in the text to link one.</p>
        )}
        {canEdit &&
          (form ? (
            <div className="mm-acts mm-linkform">
              <PickBox
                id="lk-to"
                label="Memory"
                placeholder="Search memories"
                one="memory"
                many="memories"
                value={form.to}
                shown={to?.name ?? ""}
                items={items.map((c) => ({ value: c.id, name: c.name, sub: c.sub }))}
                none={(x) => `No memory matches “${x}”.`}
                onPick={(v) => setForm({ ...form, to: v })}
              />
              <div className="f">
                <label htmlFor="lk-kind">Link</label>
                <select id="lk-kind" className="field" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value === "supersedes" ? "supersedes" : "related" })}>
                  <option value="related">Related</option>
                  <option value="supersedes">This memory replaces it</option>
                </select>
              </div>
              <div className="row2">
                <button type="button" className="btn sm" disabled={!to || busy} onClick={() => void run(() => add(form.to, form.kind)).then((ok) => ok && setForm(null))}>
                  Add link
                </button>
                <button type="button" className="btn sm" onClick={() => setForm(null)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="mm-acts">
              <button ref={addBtn} type="button" className="btn sm" onClick={() => setForm({ to: "", kind: "related" })}>
                <span aria-hidden="true">+ </span>Link a memory
              </button>
            </div>
          ))}
      </Panel>
    </Section>
  );
}

type VersionRow = MemoryDetail["versions"][number];

/** History: one row for each version, with what it changed and who made it, View, and Compare with current; a pager past 25 versions. */
export function HistorySection({ versions, onOpen }: { versions: VersionRow[]; onOpen: (v: VersionRow, mode: "text" | "diff") => void }) {
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const at = Math.min(page, Math.max(1, Math.ceil(versions.length / size)));
  const slice = versions.slice((at - 1) * size, at * size);
  return (
    <Section id="sec-hist" title="History" help="Every change to the title, description, text, tags, type or resources is a version. Open one to read it, or compare it with now.">
      <Panel>
        <ul className="mm-rows" data-testid="memory-history">
          {slice.map((v) => (
            <li key={v.id}>
              <div>
                <b>{labelOf(v, versions.indexOf(v), versions.length)}</b>
                {v.current && <> <span className="chip">Current</span></>}
                <span className="sub">
                  {whoOf(v)}, {whenOf(v.t)}
                </span>
              </div>
              <span className="row2">
                <button type="button" className="btn sm" onClick={() => onOpen(v, "text")}>
                  View
                </button>
                {!v.current && (
                  <button type="button" className="btn sm" onClick={() => onOpen(v, "diff")}>
                    Compare with current
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
        {versions.length > 25 && <Pager id="mm-hist-pager" page={at} pageSize={size} total={versions.length} onPage={setPage} onSize={(s) => (setSize(s), setPage(1))} />}
      </Panel>
    </Section>
  );
}

/** The words of what a log line did, in the one list the project's record uses; the memory's name follows the verb. */
export function logLine(act: string, words: Record<string, string>, whole: ReadonlySet<string>, name: string, count: number, day: string): string {
  const verb = words[act] ?? act;
  if (whole.has(act)) return verb;
  if (act === "open" && count > 1) return `${verb} ${name} ${count} times${day === "" ? "" : ` ${day}`}`;
  return `${verb} ${name}`;
}

/** Entries of one kind of act from one place in a row, on one day, are one line: "Opened 12 times today". Newest first, so a run is the entries next to each other. */
export function foldLog(entries: readonly MemoryLogEntry[], whoKey: (e: MemoryLogEntry) => string): { e: MemoryLogEntry; count: number }[] {
  const out: { e: MemoryLogEntry; count: number }[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && e.act === "open" && last.e.act === "open" && whoKey(last.e) === whoKey(e) && new Date(last.e.t).toDateString() === new Date(e.t).toDateString()) last.count++;
    else out.push({ e, count: 1 });
  }
  return out;
}

/** The memory's Log (the board's section 34): When, What, Who, newest first, with the memory named on every line and never any of its text. */
export function LogSection({ log, err, words, whole, name, who, now, onPage, onSize }: { log: MemoryLogPage | null; err: string; words: Record<string, string>; whole: ReadonlySet<string>; name: string; who: (e: MemoryLogEntry) => string; now: number; onPage: (p: number) => void; onSize: (s: number) => void }) {
  return (
    <Section id="h-log" title="Log" help="Who did what to this memory. A line never holds the memory's text.">
      <Panel>
        {err ? (
          <p className="hint mm-pad" role="status">
            {err}
          </p>
        ) : !log ? (
          <p className="hint mm-pad">Loading…</p>
        ) : (
          <>
            <div className="tw2">
              <table className="ptab mm-list mm-cards" aria-label="Log of this memory, newest first" data-testid="memory-log">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">What</th>
                    <th scope="col">Who</th>
                  </tr>
                </thead>
                <tbody>
                  {foldLog(log.entries, who).map(({ e, count }) => (
                    <tr key={e.seq}>
                      <td className="mm-c" data-l="When">
                        {whenOf(e.t)}
                      </td>
                      <td className="mm-c name" data-l="What">
                        {logLine(e.act, words, whole, name, count, new Date(e.t).toDateString() === new Date(now).toDateString() ? "today" : `on ${dayOf(e.t)}`)}
                      </td>
                      <td className="mm-c name" data-l="Who">
                        {who(e)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {log.total > 25 && <Pager id="mm-log-pager" page={log.page} pageSize={log.pageSize} total={log.total} onPage={onPage} onSize={onSize} />}
          </>
        )}
      </Panel>
    </Section>
  );
}

/** How many people voted each way, as Details says it. */
export const votesWords = (v: MemoryDetail["votes"]): string => `${v.up} up, ${v.down} down`;

