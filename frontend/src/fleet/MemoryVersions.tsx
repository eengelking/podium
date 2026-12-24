// A memory's history and its version dialog (#1675, mockup/podium-align-my-memories.html versionView() and section 17): what each version changed, the version's text or its Changes against another version picked in
// "Compared with", the characters, and Restore this version. The text of a version is data: it is drawn through `Md` and `TextDiff` as nodes, never as markup.
import { useEffect, useMemo, useState } from "react";
import { Modal } from "./components/Modal";
import { dayOf, refusalOf } from "./memoriesView";
import { PickBox } from "./MemoryListParts";
import { Md, type LinkTargets } from "./MemoryText";
import { whenOf } from "./recordLines";
import { diffLines, type DiffLine } from "./requestParts";
import type { MemoryDetail, MemoryVersionText, MemoriesApi } from "./respondApi";

const nf = (n: number): string => n.toLocaleString("en-US");

/** What a memory or a version holds that a diff compares. `type` and `resources` are only there when the server sent them. */
export interface VersionContent {
  name: string;
  description: string;
  body: string;
  tags: string[];
  type?: string;
  resources?: { name: string; description: string; content: string }[];
}

/** The lines of a version for a diff. A field other than the text shows only when it differs from the other side, so a change of one tag is one changed line. */
export function versionLines(c: VersionContent, other: VersionContent): string[] {
  const head: string[] = [];
  if (c.name !== other.name) head.push(`Title: ${c.name}`);
  if (c.description !== other.description) head.push(`Description: ${c.description}`);
  if (c.type !== undefined && other.type !== undefined && c.type !== other.type) head.push(`Type: ${c.type}`);
  if (c.tags.join(",") !== other.tags.join(",")) head.push(`Tags: ${c.tags.join(", ")}`);
  const res = c.resources !== undefined && other.resources !== undefined ? c.resources.flatMap((r) => [`Resource ${r.name}: ${r.description}`, ...r.content.split("\n")]) : [];
  return [...head, ...c.body.split("\n"), ...res];
}

/** Red is in `from` and not in `to`; green is the other way round. */
export const changesOf = (from: VersionContent, to: VersionContent): DiffLine[] => diffLines(versionLines(from, to), versionLines(to, from));

type Row = DiffLine | { fold: number };

/** A run of more than four lines that did not change is shown as its first and last line with "N lines that did not change" between. */
export function foldRows(lines: readonly DiffLine[]): Row[] {
  const out: Row[] = [];
  let run: DiffLine[] = [];
  const flush = () => {
    if (run.length > 4) out.push(run[0]!, { fold: run.length - 2 }, run[run.length - 1]!);
    else out.push(...run);
    run = [];
  };
  for (const l of lines) {
    if (l.sign === " ") run.push(l);
    else (flush(), out.push(l));
  }
  flush();
  return out;
}

const SIGN_CLASS = { "+": "a", "-": "r", " ": undefined } as const;
const SIGN_MARK = { "+": "+", "-": "−", " ": "" } as const;

/** The diff of two versions: a sign and a tint, a run that did not change folded, and "No change in the text." when nothing differs. */
function VersionDiff({ lines, label }: { lines: DiffLine[]; label: string }) {
  const changed = lines.some((l) => l.sign !== " ");
  return (
    <div className="mm-diff" role="group" aria-label={label} data-testid="version-diff">
      {!changed && <p className="hint mm-pad">No change in the text.</p>}
      {foldRows(lines).map((r, i) =>
        "fold" in r ? (
          <div key={i} className="mm-fold">
            <span />
            <span>{r.fold} lines that did not change</span>
          </div>
        ) : (
          <div key={i} className={SIGN_CLASS[r.sign]}>
            <span aria-hidden="true">{SIGN_MARK[r.sign]}</span>
            <span>
              {r.sign === "+" && <span className="vh">Added: </span>}
              {r.sign === "-" && <span className="vh">Removed: </span>}
              {r.text || " "}
            </span>
          </div>
        ),
      )}
    </div>
  );
}

type VersionRow = MemoryDetail["versions"][number];

/** What a version is called in History and as the dialog's title: the server's words where it sends them, else the author's kind, and the first and the current version by their place. */
export function labelOf(v: VersionRow, index: number, total: number): string {
  if (v.label) return v.label;
  if (index === total - 1 && total > 1) return "First version";
  if (v.current) return "Current version";
  if (v.authorKind === "review") return "Edited by the review, approved by you";
  return v.authorKind === "agent" ? "Edited by an agent" : "Edited in the console";
}

/** Who made a version, for the line under its label. */
export const whoOf = (v: VersionRow): string => (v.authorKind === "agent" ? `Agent ${v.authorName}` : v.authorName);

const contentOf = (m: MemoryDetail["memory"]): VersionContent => ({ name: m.name, description: m.description, body: m.body, tags: m.tags, type: m.type, resources: m.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) });
const fromVersion = (v: MemoryVersionText): VersionContent => ({ name: v.name, description: v.description, body: v.body, tags: v.tags, ...(v.type !== undefined ? { type: v.type } : {}), ...(v.resources ? { resources: v.resources } : {}) });

/**
 * One version: its Text, or its Changes against the version picked in Compared with (the current one to begin with), at 820 px (the maintainer's ruling Q8). A version other than the current one can be restored by
 * whoever may change the memory.
 */
export function VersionDialog({ api, memory, versions, versionId, mode, canRestore, targets, words, onRestore, onClose }: { api: MemoriesApi; memory: MemoryDetail["memory"]; versions: VersionRow[]; versionId: string; mode: "text" | "diff"; canRestore: boolean; targets: LinkTargets; words: readonly string[]; onRestore: (v: { id: string; t: number }) => void; onClose: () => void }) {
  const current = versions.find((v) => v.current) ?? versions[0]!;
  const [shown, setShown] = useState<"text" | "diff">(mode);
  const [against, setAgainst] = useState(current.id);
  const [texts, setTexts] = useState<Map<string, VersionContent>>(() => new Map([[current.id, contentOf(memory)]]));
  const [err, setErr] = useState("");
  const want = useMemo(() => [versionId, against], [versionId, against]);
  useEffect(() => {
    let live = true;
    for (const id of want) {
      if (texts.has(id)) continue;
      api.version(memory.id, id).then(
        (r) => live && setTexts((t) => new Map(t).set(id, fromVersion(r.version))),
        (e: unknown) => live && setErr(refusalOf(e)),
      );
    }
    return () => {
      live = false;
    };
  }, [api, memory.id, want, texts]);
  const index = versions.findIndex((v) => v.id === versionId);
  const v = versions[index] ?? current;
  const label = labelOf(v, index, versions.length);
  const others = versions.filter((x) => x.id !== v.id);
  const text = texts.get(v.id);
  const base = texts.get(against);
  const againstRow = versions.find((x) => x.id === against) ?? current;
  const againstLabel = labelOf(againstRow, versions.indexOf(againstRow), versions.length);
  const label2 = (x: VersionRow) => `${labelOf(x, versions.indexOf(x), versions.length)}, ${dayOf(x.t)}`;
  return (
    <Modal titleId="ver-title" title={label} sub={`${memory.name}. ${whoOf(v)}, ${whenOf(v.t)}`} className="sm mm-wide" wrapClass="adminv" onClose={onClose}>
      <div className="sbody">
        <div className="row2 mm-gap0">
          <span className="seg" role="group" aria-label="Show">
            <button type="button" aria-pressed={shown === "text"} onClick={() => setShown("text")}>
              Text
            </button>
            <button type="button" aria-pressed={shown === "diff"} disabled={others.length === 0} onClick={() => setShown("diff")}>
              Changes
            </button>
          </span>
          {shown === "diff" && (
            <div className="mm-inline">
              <span className="mm-flabel" aria-hidden="true">
                Compared with
              </span>
              <PickBox
                id="ver-against"
                label="Compared with"
                hideLabel
                placeholder="Search versions by date or author"
                one="version"
                many="versions"
                value={against}
                shown={label2(againstRow)}
                items={others.map((x) => ({ value: x.id, name: label2(x), sub: `${whoOf(x)}, ${whenOf(x.t)}` }))}
                none={(x) => `No version matches “${x}”.`}
                onPick={setAgainst}
              />
            </div>
          )}
        </div>
        {err && (
          <p className="hint" role="alert">
            {err}
          </p>
        )}
        {shown === "diff" && <p className="hint">Red is in this version and not in {againstLabel.toLowerCase()}. Green is the other way round.</p>}
        {text === undefined || (shown === "diff" && base === undefined) ? (
          !err && <p className="hint">Loading…</p>
        ) : shown === "diff" ? (
          <VersionDiff lines={changesOf(text, base!)} label={`Changes from this version to ${againstLabel}`} />
        ) : (
          <div className="mm-quote" data-testid="version-text">
            <div className="mm-body">
              <Md text={text.body} targets={targets} words={words} />
            </div>
          </div>
        )}
        {text && (
          <p className="hint mm-gap">
            {nf(text.body.length)} characters.{v.current ? " This is what agents get now." : ""}
          </p>
        )}
      </div>
      <div className="sfoot">
        {canRestore && !v.current && text !== undefined && text.body !== memory.body && (
          <button type="button" className="btn" aria-haspopup="dialog" onClick={() => onRestore({ id: v.id, t: v.t })}>
            Restore this version…
          </button>
        )}
        <span className="grow" />
        <button type="button" className="btn pri" onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}
