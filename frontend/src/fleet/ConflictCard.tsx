// The open conflict of a sync, settled in three steps (#1677, SPEC 13.5 and 13.8, mockup/podium-align-my-memories.html section 21): 1. choose what to keep in each change, 2. check the result line by line,
// 3. save it. Nothing is saved until the person presses Save; "Keep ... for all" only chooses. The texts of the two sides are the person's own and are drawn as text nodes, never as markup.
import { useEffect, useMemo, useRef, useState } from "react";
import { Panel, Section } from "./admin/Page";
import { IconCheck, IconWarn } from "./components/Icons";
import { dropNotice, raiseNotice } from "./components/noticeStore";
import { Tip } from "./components/Tip";
import { autoMerged, changesOf, emptyChoices, hasMarker, recordOf, resultRows, wholeText, wordMarks, type Change, type Choice, type Choices } from "./conflictModel";
import { dayOf, hashOf, refusalOf } from "./memoriesView";
import { whenOf } from "./recordLines";
import type { SyncApi, SyncConflictDetail, SyncConflictRow, SyncRecord } from "./respondApi";

const TYPES: SyncRecord["type"][] = ["user", "feedback", "project", "reference"];

/** How long "Conflict resolved" stays in the lower-right corner. */
const RESOLVED_LIFE_MS = 20_000;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The words after "touched only" for the changes the merge settled by itself. */
function whoseWords(sides: Set<"local" | "server" | "both">): string {
  if (sides.size > 1) return "touched only one side";
  const only = [...sides][0];
  return only === "server" ? "touched only the server's side" : only === "local" ? "touched only the file's side" : "was the same on both sides";
}

/** A side's text with the words it added marked (compared with the version both were made from, or with the other side when that is gone). */
function Words({ base, text }: { base: string; text: string }) {
  return (
    <>
      {wordMarks(base, text).map((w, i) =>
        w.added ? (
          <ins key={i} className="mm-wd">
            {w.text}
          </ins>
        ) : (
          <span key={i}>{w.text}</span>
        ),
      )}
    </>
  );
}

function Side({ c, which, label, choices, onPick }: { c: Change; which: "file" | "server"; label: string; choices: Choices; onPick: (p: Choice) => void }) {
  const text = which === "file" ? c.file : c.server;
  const other = which === "file" ? c.server : c.file;
  const picked = choices.pick[c.key];
  const on = picked === which || picked === "both";
  const shown = text === "" && c.kind === "tags" ? "none" : text;
  return (
    <div className={on ? "mm-cside mm-picked" : "mm-cside"}>
      <div className="mm-sideh">
        <b>{label}</b>
        <button type="button" className="btn sm" aria-pressed={picked === which} onClick={() => onPick(which)}>
          {picked === which && <IconCheck />}
          {picked === which ? "Keeping this" : "Keep this"}
        </button>
      </div>
      <div className="mm-sidet">{shown === text ? <Words base={c.base ?? other} text={text} /> : shown}</div>
    </div>
  );
}

function ChangePanel({ c, k, n, machine, choices, set, onPick }: { c: Change; k: number; n: number; machine: string; choices: Choices; set: (to: Partial<Choices>) => void; onPick: (key: string, p: Choice) => void }) {
  const picked = choices.pick[c.key];
  const badge = !picked ? (
    <span className="badge serious">
      <IconWarn />
      Not chosen yet
    </span>
  ) : (
    <span className="badge ok">
      <IconCheck />
      {picked === "file" ? "Keeping the file's" : picked === "server" ? "Keeping the server's" : picked === "both" ? "Keeping both" : "Your own text"}
    </span>
  );
  const own = choices.text[c.key] ?? c.server;
  const write = (v: string) => set({ text: { ...choices.text, [c.key]: v } });
  const id = `hunk-t-${k}`;
  return (
    <Panel className="mm-change">
      <section className="mm-hunk" id={`hunk-${k}`} aria-labelledby={`hunk-h-${k}`}>
        <div className="mm-hunkh">
          <h3 id={`hunk-h-${k}`}>
            Change {k + 1} of {n}: {c.where}
          </h3>
          {badge}
        </div>
        <p className="hint mm-pad0">{c.kind === "body" ? "Both sides rewrote this line." : `Both sides changed ${c.call}.`} Words in green are what each side added.</p>
        <div className="mm-sides">
          <Side c={c} which="file" label={`The file on ${machine}`} choices={choices} onPick={(p) => onPick(c.key, p)} />
          <Side c={c} which="server" label="The server" choices={choices} onPick={(p) => onPick(c.key, p)} />
        </div>
        <div className="mm-row2">
          {c.canBoth && (
            <button type="button" className="btn sm" aria-pressed={picked === "both"} onClick={() => onPick(c.key, "both")}>
              Keep both, the file's first
            </button>
          )}
          <button type="button" className="btn sm" aria-pressed={picked === "edit"} onClick={() => onPick(c.key, "edit")}>
            Write it yourself
          </button>
        </div>
        {picked === "edit" && (
          <div className="f">
            <label htmlFor={id}>Your text for {c.call}</label>
            {c.kind === "body" ? (
              <textarea id={id} className="field" value={own} onChange={(e) => write(e.target.value)} />
            ) : c.kind === "type" ? (
              <select id={id} className="field mm-short" value={own} onChange={(e) => write(e.target.value)}>
                {TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            ) : (
              <input id={id} className="field" value={own} onChange={(e) => write(e.target.value)} />
            )}
          </div>
        )}
      </section>
    </Panel>
  );
}

export function ConflictCard({ row, api, onDone }: { row: SyncConflictRow; api: SyncApi; onDone: () => Promise<void> }) {
  const [d, setD] = useState<SyncConflictDetail | null>(null);
  const [err, setErr] = useState("");
  const [choices, setChoices] = useState<Choices>(emptyChoices);
  const [busy, setBusy] = useState(false);
  // What a screen reader is told (the board's `say`): a hidden live region of this page, never a callout.
  const [said, setSaid] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = (text: string) => {
    clearTimeout(timer.current);
    setSaid("");
    timer.current = setTimeout(() => setSaid(text), 30);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const toggled = useRef(false);
  const wholeBtn = useRef<HTMLButtonElement>(null);
  const wholeArea = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    let live = true;
    api
      .conflict(row.id)
      .then((r) => live && setD(r))
      .catch((e) => live && setErr(refusalOf(e)));
    return () => {
      live = false;
    };
  }, [api, row.id]);
  const changes = useMemo(() => (d ? changesOf(d.parts) : []), [d]);
  const byHand = choices.whole !== null;
  useEffect(() => {
    if (toggled.current) (byHand ? wholeArea : wholeBtn).current?.focus();
  }, [byHand]);
  if (!d) {
    return err ? (
      <div className="errbox" role="alert">
        {err}
      </div>
    ) : (
      <p className="hint">Loading…</p>
    );
  }
  const N = changes.length;
  const done = changes.filter((c) => choices.pick[c.key]).length;
  const ready = done === N || byHand;
  const marked = hasMarker(changes, choices);
  const set = (to: Partial<Choices>) => setChoices((c) => ({ ...c, ...to }));
  // Pressing the choice that is already made takes it back (the board's `pick`), and each press is announced.
  const pick = (key: string, p: Choice) => {
    const k = changes.findIndex((c) => c.key === key);
    const on = choices.pick[key] === p ? undefined : p;
    setChoices((c) => {
      const { [key]: _gone, ...rest } = c.pick;
      return { ...c, pick: on ? { ...rest, [key]: on } : rest, whole: null };
    });
    say(on ? `Change ${k + 1}: chosen. The result is updated.` : `Change ${k + 1}: not chosen.`);
  };
  const all = (p: "server" | "file") => {
    setChoices((c) => ({ ...c, pick: Object.fromEntries(changes.map((x) => [x.key, p])), whole: null }));
    say(`${plural(N, "change", "changes")}: chosen. The result is updated.`);
  };
  const jump = (k: number) => {
    const el = document.getElementById(`hunk-${k}`);
    el?.scrollIntoView?.({ block: "start" });
    el?.querySelector("button")?.focus();
  };
  const toggleWhole = () => {
    toggled.current = true;
    set({ whole: byHand ? null : wholeText(d.parts, changes, choices) });
  };
  const save = async () => {
    const first = changes.findIndex((c) => !choices.pick[c.key]);
    if (!byHand && first >= 0) {
      jump(first);
      say(`Change ${first + 1} needs a choice first.`);
      return;
    }
    if (marked) {
      say("Remove the markers from the text first.");
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await api.resolve(row.id, { content: recordOf(d.draft, d.parts, changes, choices) });
      const id = `conflict-resolved-${row.id}`;
      raiseNotice(
        {
          id,
          severity: "info",
          name: "Conflict resolved",
          onClose: () => dropNotice(id),
          body: (
            <>
              <b>Conflict resolved.</b> Saved as a new version. {row.machine} gets it at its next sync.
            </>
          ),
          actions: (
            <a className="btn sm" href={hashOf({ view: "memory", id: row.memoryId })} onClick={() => dropNotice(id)}>
              Open the memory
            </a>
          ),
        },
        RESOLVED_LIFE_MS,
      );
      await onDone();
      document.querySelector(".page-h")?.scrollIntoView?.({ block: "start" });
    } catch (e) {
      setErr(refusalOf(e));
    } finally {
      setBusy(false);
    }
  };
  const auto = autoMerged(d.parts);
  const A = auto.lines.length;
  const rows = resultRows(d.parts, changes, choices);
  const left = N - done;
  const need = marked ? "Remove the markers (<<<<<<<, ======= and >>>>>>>) from the text first." : ready ? "Saving makes a new version from both sides." : `Choose ${plural(left, "more change", "more changes")} in step 1 first.`;
  return (
    <div className="mm-steps" data-testid="conflict">
      <div className="vh" role="status" aria-live="polite" data-testid="conflict-live">
        {said}
      </div>
      <section className="panel mm-confhead" aria-labelledby="conf-h">
        <div className="dhead">
          <div>
            <h2 id="conf-h">
              <a className="mm-open" href={hashOf({ view: "memory", id: row.memoryId })}>
                {d.server.name}
              </a>
            </h2>
            <p className="hint">
              {row.machine} synced {whenOf(row.createdAt)}. Its file and the server both changed this memory since the version{d.baseAt !== null ? ` from ${dayOf(d.baseAt)}` : " both were made from"}. Until you save, agents get the server's version and the file stays as it is.
            </p>
          </div>
        </div>
      </section>
      <Section
        id="step1"
        title={
          <>
            1. Choose what to keep in each change <span className="mm-step-n">{done} of {N} chosen</span>
          </>
        }
        help={`${plural(N, "change", "changes")} touch${N === 1 ? "es" : ""} the same lines on both sides.${A > 0 ? ` ${A === 1 ? "1 more change" : `${A} more changes`}, on ${A === 1 ? "line" : "lines"} ${auto.lines.join(", ")}, ${whoseWords(auto.sides)}, so ${A === 1 ? "it was" : "they were"} merged by itself.` : ""}`}
      >
        <div className="mm-changes">
          {changes.map((c, k) => (
            <ChangePanel key={c.key} c={c} k={k} n={N} machine={row.machine} choices={choices} set={set} onPick={pick} />
          ))}
        </div>
        <div className="mm-row2">
          <button type="button" className="btn sm" onClick={() => all("server")}>
            Keep the server's for all
          </button>
          <button type="button" className="btn sm" onClick={() => all("file")}>
            Keep the file's for all
          </button>
        </div>
      </Section>
      <Section
        id="step2"
        title="2. Check the result"
        help="The whole memory as it will be saved. It updates as you choose in step 1. Marked lines came from a change."
        tools={
          <button ref={wholeBtn} type="button" className="btn sm" onClick={toggleWhole}>
            {byHand ? "Back to change by change" : "Edit the whole result"}
          </button>
        }
      >
        <Panel>
          {byHand ? (
            <div className="f mm-pad">
              <label htmlFor="whole">The whole result</label>
              <textarea ref={wholeArea} id="whole" className="field mm-tall" value={choices.whole ?? ""} onChange={(e) => set({ whole: e.target.value })} />
              <span className="hint">You are writing the result by hand, so the choices in step 1 no longer apply.</span>
            </div>
          ) : (
            <ol className="mm-result" aria-label="The result, line by line">
              {rows.map((r, i) => (
                <li key={i} className={r.tone === "open" ? "mm-rl mm-open-hunk" : r.tone === "from" ? "mm-rl mm-from" : r.tone === "auto" ? "mm-rl mm-auto" : "mm-rl"}>
                  <span className="mm-ln">{r.n}</span>
                  <span>
                    {r.tone === "open" ? (
                      <a
                        className="mm-jump"
                        href={`#hunk-${r.open}`}
                        onClick={(e) => {
                          e.preventDefault();
                          jump(r.open!);
                        }}
                      >
                        Change {r.open! + 1} goes here. Choose it in step 1.
                      </a>
                    ) : (
                      <>
                        {r.tag && <span className="mm-src">{r.tag}</span>}
                        {r.text || " "}
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </Panel>
      </Section>
      <Section id="step3" title="3. Save">
        <Panel>
          <div className="mm-acts mm-savebar">
            <Tip bare text={`The result becomes the memory's new version, on the server and, at its next sync, in the file on ${row.machine}.`}>
              {(describedBy) => (
                <button type="button" className="btn pri" aria-disabled={!ready || marked || busy} aria-describedby={`${describedBy} c-need`} onClick={() => void save()}>
                  Save the result
                </button>
              )}
            </Tip>
            <span className="hint" id="c-need">
              {need}
            </span>
          </div>
          {err && (
            <div className="errbox" role="alert">
              {err}
            </div>
          )}
        </Panel>
      </Section>
    </div>
  );
}
