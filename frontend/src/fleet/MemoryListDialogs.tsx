// The dialogs of a project's list in My memories (#1674, mockup/podium-align-my-memories.html sections 10 and 11): Rename project, the four bulk dialogs, and the row menu's Share, Delete and Vote down. Each says what will
// happen to which rows, and which selected rows it skips and why, before anything happens. The text of a memory is drawn as text.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IconWarn, IconX } from "./components/Icons";
import { Modal } from "./components/Modal";
import { refusalOf } from "./memoriesView";
import { PickBox, TagField, TAGS_MAX } from "./MemoryListParts";
import { offersApi, type MemoriesApi, type MemoryListRow, type OffersApi, type RequestsApi } from "./respondApi";

const DAY = 86_400_000;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The day the trash keeps a memory until, in UTC: "Jan 17". */
export const untilWord = (now: number): string => {
  const d = new Date(now + 30 * DAY);
  return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
const many = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`;

function Failed({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="mm-ferr" role="alert">
      <IconX />
      <span>{text}</span>
    </div>
  );
}

/** Rename project: letters, digits and hyphens, at most 60. A wrong name shows the error under the field and keeps the dialog open. */
export function RenameDialog({ api, project, onClose, onDone }: { api: MemoriesApi; project: { id: number; name: string }; onClose: () => void; onDone: (name: string) => void }) {
  const [name, setName] = useState(project.name);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const send = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.renameProject(project.id, name.trim());
      onDone(r.name);
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="rn-title" title={`Rename ${project.name}`} className="sm mm-form" wrapClass="adminv" initialFocus={field} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div className="sbody">
          <div className="f">
            <label htmlFor="rn-name">Project name</label>
            <input id="rn-name" className="field" value={name} maxLength={60} ref={field} aria-describedby="rn-help" aria-invalid={err !== ""} onChange={(e) => (setName(e.target.value), setErr(""))} />
            <span className="hint" id="rn-help">
              Letters, digits and hyphens, at most 60. Everyone in the project sees the new name. The repository name still finds it.
            </span>
            <Failed text={err} />
          </div>
        </div>
        <div className="sfoot">
          <button type="submit" className="btn pri" disabled={busy}>
            Rename
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** What a bulk action reaches: the rows that are the reader's own personal memories, and why each of the others is skipped. */
function bulkScope(rows: MemoryListRow[], global: boolean) {
  const own = rows.filter((m) => m.mine === true && m.kind === "personal");
  return { own, others: rows.filter((m) => m.mine !== true), project: rows.filter((m) => m.mine === true && m.kind === "project"), shareable: global ? [] : own, global };
}

const skipLine = (n: number, why: string): ReactNode => (n > 0 ? <li key={why}><b>Skipped, {many(n, "memory", "memories")}:</b> {why}</li> : null);

export type Said = { title: string; text: string; undo?: { label: string; run: () => Promise<void> } };

/** Add tags to the selected memories of yours: each that changes gets a new version, and one that already has 10 tags gets only what fits. */
export function BulkTagDialog({ api, rows, counts, global, onClose, onDone }: { api: MemoriesApi; rows: MemoryListRow[]; counts: ReadonlyMap<string, number>; global: boolean; onClose: () => void; onDone: (said: Said) => void }) {
  const s = bulkScope(rows, global);
  const [add, setAdd] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (add.length === 0) return setErr("Type a tag first.");
    setBusy(true);
    const failed: string[] = [];
    for (const m of s.own) {
      const next = [...new Set([...m.tags, ...add])].slice(0, TAGS_MAX);
      if (next.length === m.tags.length || m.version == null) continue;
      try {
        await api.edit(m.id, { version: m.version, tags: next });
      } catch (e) {
        failed.push(`${m.name}: ${refusalOf(e)}`);
      }
    }
    setBusy(false);
    if (failed.length > 0) return setErr(`Some were not changed. ${failed.slice(0, 3).join(" ")}`);
    onDone({ title: "Tags added", text: `${add.join(", ")} on ${many(s.own.length, "memory", "memories")}.` });
  };
  return (
    <Modal titleId="bt-title" title="Add tags" sub={`To ${many(s.own.length, "memory", "memories")} of yours`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <div className="f">
          <span className="mm-flabel">Tags to add</span>
          <TagField ctx="bulk" tags={add} label="the selected memories" canEdit form counts={counts} onChange={(t) => (setAdd(t), setErr(""))} />
        </div>
        <ul className="mm-skips">
          {skipLine(s.others.length, "other people's. Only an owner changes a memory's tags.")}
          {skipLine(s.project.length, "project memories. A change to one is a request to its maintainers, from its page.")}
        </ul>
        <p className="hint">Each memory that changes gets a new version. A memory that already has 10 tags gets only what fits.</p>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={s.own.length === 0 || busy} onClick={() => void run()}>
          Add to {s.own.length}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** Remove tags from the selected memories of yours: the tags on them, each with how many it is on. */
export function BulkUntagDialog({ api, rows, global, onClose, onDone }: { api: MemoriesApi; rows: MemoryListRow[]; global: boolean; onClose: () => void; onDone: (said: Said) => void }) {
  const s = bulkScope(rows, global);
  const tags = useMemo(() => [...new Set(s.own.flatMap((m) => m.tags))].sort((a, b) => a.localeCompare(b)), [s.own]);
  const [rm, setRm] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    const failed: string[] = [];
    for (const m of s.own) {
      if (!m.tags.some((t) => rm.has(t)) || m.version == null) continue;
      try {
        await api.edit(m.id, { version: m.version, tags: m.tags.filter((t) => !rm.has(t)) });
      } catch (e) {
        failed.push(`${m.name}: ${refusalOf(e)}`);
      }
    }
    setBusy(false);
    if (failed.length > 0) return setErr(`Some were not changed. ${failed.slice(0, 3).join(" ")}`);
    onDone({ title: "Tags removed", text: `${[...rm].join(", ")} came off your selected memories.` });
  };
  return (
    <Modal titleId="ut-title" title="Remove tags" sub={`From ${many(s.own.length, "memory", "memories")} of yours`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        {tags.length > 0 ? (
          <fieldset className="mm-fs">
            <legend>Tags to remove</legend>
            <div className="mm-checks">
              {tags.map((t) => (
                <label key={t} className="mm-check">
                  <input type="checkbox" checked={rm.has(t)} onChange={(e) => setRm((p) => new Set(e.target.checked ? [...p, t] : [...p].filter((x) => x !== t)))} /> {t}{" "}
                  <span className="hint">on {s.own.filter((m) => m.tags.includes(t)).length}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="hint">The selected memories of yours have no tags.</p>
        )}
        <ul className="mm-skips">
          {skipLine(s.others.length, "other people's.")}
          {skipLine(s.project.length, "project memories. A change to one is a request to its maintainers, from its page.")}
        </ul>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={rm.size === 0 || busy} onClick={() => void run()}>
          Remove
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/**
 * Share (one memory from its row, or the selected ones): with everyone in the project, which makes each a project memory, or with one member, who is offered a copy to save or decline. It says which rows it skips
 * and why, and that making a project memory cannot be undone.
 */
export function ShareDialog({ requests, offers = offersApi, rows, project, global, title, onClose, onDone }: { requests: RequestsApi | undefined; offers?: OffersApi; rows: MemoryListRow[]; project: { id: number; name: string } | null; global: boolean; title: string; onClose: () => void; onDone: (said: Said) => void }) {
  const s = bulkScope(rows, global);
  const [to, setTo] = useState<"project" | "member">("project");
  const [members, setMembers] = useState<{ id: number; name: string }[] | null>(null);
  const [who, setWho] = useState<number | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (to !== "member" || project === null || members !== null) return;
    let live = true;
    offers.members(project.id).then(
      (r) => live && (setMembers(r.members), setWho((w) => w ?? r.members[0]?.id ?? null)),
      (e: unknown) => live && (setMembers([]), setErr(refusalOf(e))),
    );
    return () => {
      live = false;
    };
  }, [to, project, members, offers]);
  const list = s.shareable;
  const chosen = members?.find((m) => m.id === who) ?? null;
  const send = async () => {
    if (busy || project === null) return;
    setBusy(true);
    const failed: string[] = [];
    let done = 0;
    for (const m of list) {
      if (m.version == null) continue;
      try {
        if (to === "project") await requests!.send(project.id, { action: "add", sourceMemory: m.id, version: m.version });
        else await offers.offer(m.id, chosen!.id, m.version);
        done++;
      } catch (e) {
        failed.push(`${m.name}: ${refusalOf(e)}`);
      }
    }
    setBusy(false);
    if (failed.length > 0 && done === 0) return setErr(`Nothing was shared. ${failed.slice(0, 3).join(" ")}`);
    const rest = failed.length > 0 ? ` ${many(failed.length, "memory was", "memories were")} not shared: ${failed.slice(0, 2).join(" ")}` : "";
    onDone(
      to === "project"
        ? { title: done === 1 ? "Sent to the project" : `${done} sent to the project`, text: `Members of ${project.name} and their agents read ${done === 1 ? "it" : "them"} once ${done === 1 ? "it is" : "they are"} approved.${rest}` }
        : done === 1
          ? { title: `Offered to ${chosen!.name}`, text: `${chosen!.name} has a copy of this version in their Inbox for 30 days. You can withdraw it from Inbox > Sent.${rest}` }
          : { title: `Offered ${done} to ${chosen!.name}`, text: `They are in their Inbox for 30 days. You can withdraw them from Inbox > Sent.${rest}` },
    );
  };
  const label = to === "project" ? (list.length === 1 ? "Make it a project memory" : `Make ${list.length} project memories`) : `Share ${list.length} with ${chosen?.name ?? "a member"}`;
  return (
    <Modal titleId="sh-title" title={title} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <fieldset className="mm-fs">
          <legend>Share with</legend>
          <label className={`mm-choice${to === "project" ? " mm-on" : ""}`}>
            <input type="radio" name="share-to" checked={to === "project"} onChange={() => setTo("project")} />
            <span className="mm-titled">
              Everyone in {project?.name ?? "the project"}
              <span className="hint">
                {many(s.shareable.length, "memory becomes a project memory", "memories become project memories")}. Members and their agents read {s.shareable.length === 1 ? "it" : "them"} and get each change you approve. A project memory stays one: it cannot be made
                personal again or moved to another project.
              </span>
            </span>
          </label>
          <label className={`mm-choice${to === "member" ? " mm-on" : ""}`}>
            <input type="radio" name="share-to" checked={to === "member"} onChange={() => setTo("member")} />
            <span className="mm-titled">
              One member
              <span className="hint">They get a copy of each to save or decline. Your later edits do not reach their copy. You can withdraw them from Inbox &gt; Sent until they save them.</span>
            </span>
          </label>
          {to === "member" && (
            <div className="mm-sharemem">
              <PickBox
                id="share-who"
                label={`Member of ${project?.name ?? "the project"}`}
                placeholder="Search members by name"
                one="member"
                many="members"
                items={(members ?? []).map((m) => ({ value: String(m.id), name: m.name }))}
                shown={chosen?.name ?? ""}
                value={who === null ? "" : String(who)}
                none={(x) => `No member matches “${x}”.`}
                onPick={(v) => setWho(Number(v))}
              />
            </div>
          )}
        </fieldset>
        <ul className="mm-skips">
          {skipLine(s.others.length, "other people's.")}
          {skipLine(s.project.length, "project memories already.")}
          {skipLine(global && s.own.length > 0 ? s.own.length : 0, "Global, which is about you and is never shared.")}
        </ul>
        {to === "project" && list.length > 0 && (
          <p className="mm-warnline">
            <IconWarn />
            Making {list.length === 1 ? "it a project memory" : "them project memories"} cannot be undone.
          </p>
        )}
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={list.length === 0 || busy || (to === "member" && chosen === null) || (to === "project" && !requests)} onClick={() => void send()}>
          {label}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <span className="grow">{to === "member" ? "Shows in their Inbox for 30 days." : ""}</span>
      </div>
    </Modal>
  );
}

/** Delete one memory, or the selected ones: what waits in Recently deleted and until when, and which rows are skipped. Each moves from the version the person saw. */
export function DeleteDialog({ api, rows, now, title, onClose, onDone }: { api: MemoriesApi; rows: MemoryListRow[]; now: number; title: string; onClose: () => void; onDone: (said: Said) => void }) {
  const s = { own: rows.filter((m) => m.mine === true), others: rows.filter((m) => m.mine !== true) };
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const run = async () => {
    setBusy(true);
    const gone: MemoryListRow[] = [];
    const failed: string[] = [];
    for (const m of s.own) {
      if (m.version == null) continue;
      try {
        await api.remove(m.id, m.version);
        gone.push(m);
      } catch (e) {
        failed.push(`${m.name}: ${refusalOf(e)}`);
      }
    }
    setBusy(false);
    if (failed.length > 0 && gone.length === 0) return setErr(`Nothing was deleted. ${failed.slice(0, 3).join(" ")}`);
    onDone({
      title: gone.length === 1 ? "Deleted" : `${gone.length} memories deleted`,
      text: `${gone.length === 1 ? "It is" : "They are"} in Recently deleted until ${untilWord(now)}.${failed.length > 0 ? ` ${many(failed.length, "memory was", "memories were")} not deleted: ${failed.slice(0, 2).join(" ")}` : ""}`,
      undo: { label: "Undo: restore them", run: async () => void (await Promise.all(gone.map((m) => api.restore(m.id)))) },
    });
  };
  return (
    <Modal titleId="dl-title" title={title} role="alertdialog" describedBy="dl-desc" className="sm mm-form" wrapClass="adminv" initialFocus={cancel} onClose={onClose}>
      <div className="sbody">
        <div className="callout mm-ask" id="dl-desc">
          <IconWarn className="wicon" />
          <p>
            Your agents stop getting {s.own.length === 1 ? "it" : "them"} now. {s.own.length === 1 ? "It waits" : "They wait"} in Recently deleted, with {s.own.length === 1 ? "its" : "their"} text, until {untilWord(now)}, and you can restore {s.own.length === 1 ? "it" : "them"} there.
          </p>
        </div>
        <ul className="mm-skips">
          {skipLine(s.others.length, "other people's. Flag one instead if it is wrong.")}
        </ul>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn bad" disabled={s.own.length === 0 || busy} onClick={() => void run()}>
          {rows.length === 1 ? "Delete" : `Delete ${s.own.length}`}
        </button>
        <button ref={cancel} type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}

/** The reasons of Vote down, in the board's words (#1675). Unsafe also flags the memory, and Not relevant counts for less and does not. */
const DOWN_REASONS = [
  ["wrong", "Wrong", "It says something that is not true."],
  ["outdated", "Outdated", "It was true, and is not now."],
  ["unsafe", "Unsafe", "It could lead an agent to do harm. This also flags it."],
  ["not-relevant", "Not relevant", "Fine, but not useful here. It counts for less."],
] as const;
export type DownReason = (typeof DOWN_REASONS)[number][0];

/** What a vote down says in the lower-right notice. */
const downSaid = (reason: DownReason): Said => ({ title: "Voted down", text: reason === "not-relevant" ? "Counted lightly, and left out of your later searches in that session." : reason === "unsafe" ? "It moves down in searches, and it is flagged." : "It moves down in searches." });

/** Vote down: why, with the four reasons the server counts. The board's order and words; Not relevant is the one a person picks most, so it is the one chosen first. */
export function VoteDownDialog({ api, row, onClose, onDone }: { api: MemoriesApi; row: { id: string; name: string }; onClose: () => void; onDone: (said: Said, reason: DownReason) => void }) {
  const [reason, setReason] = useState<DownReason>("not-relevant");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    try {
      await api.vote(row.id, reason);
      onDone(downSaid(reason), reason);
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal titleId="vd-title" title={`Vote down ${row.name}`} className="sm mm-form" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <fieldset className="mm-fs">
          <legend>Why?</legend>
          {DOWN_REASONS.map(([k, label, help]) => (
            <label key={k} className={`mm-choice${reason === k ? " mm-on" : ""}`}>
              <input type="radio" name="reason" value={k} checked={reason === k} onChange={() => setReason(k)} />
              <span className="mm-titled">
                {label}
                <span className="hint">{help}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Failed text={err} />
      </div>
      <div className="sfoot">
        <button type="button" className="btn pri" disabled={busy} onClick={() => void send()}>
          Vote down
        </button>
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Modal>
  );
}
