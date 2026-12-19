// The model of a conflict, change by change (#1677, SPEC 13.5 and 13.8, mockup/podium-align-my-memories.html section 21 "Conflicts"). Pure: the server hands over the parts of a conflict (the shared merge code of
// plugin/core makes them), and this turns them into the changes a person chooses between, the result line by line, and the record that is saved. Nothing here builds markup; the page places text nodes.
import type { SyncConflictParts, SyncRecord, SyncTextSegment } from "./respondApi";

export type Choice = "file" | "server" | "both" | "edit";

/** One change the person settles: a field both sides changed differently, the tags (when no base could merge them), or a stretch of the text. */
export interface Change {
  key: string;
  kind: "name" | "description" | "type" | "tags" | "body";
  /** What the heading says after "Change k of N:": `line 3`, `title`, `description`, `type` or `tags`. */
  where: string;
  /** What the person calls it in "Your text for …". */
  call: string;
  /** What the version both sides were made from said, or null when it was purged. */
  base: string | null;
  file: string;
  server: string;
  /** Whether "Keep both, the file's first" makes sense: not for a title or a type, which hold one value. */
  canBoth: boolean;
  /** The stretch of the text it is, for a change of the text. */
  seg?: number;
}

export interface Choices {
  pick: Record<string, Choice>;
  text: Record<string, string>;
  /** The whole result written by hand, or null while it is made change by change. */
  whole: string | null;
}

export const emptyChoices = (): Choices => ({ pick: {}, text: {}, whole: null });

const FIELD_WORDS = { name: ["title", "the title"], description: ["description", "the description"], type: ["type", "the type"] } as const;

/** The tags as a person writes them: one line, separated by commas. */
export const tagsText = (tags: string[]): string => tags.join(", ");
const tagsOf = (text: string): string[] => [...new Set(text.split(",").map((t) => t.trim()).filter(Boolean))];

/** The changes of a conflict in the order a record reads: the title, the description, the type, the tags, then the text from its first line. */
export function changesOf(parts: SyncConflictParts): Change[] {
  const out: Change[] = [];
  for (const f of parts.fields) {
    const [where, call] = FIELD_WORDS[f.field];
    out.push({ key: f.field, kind: f.field, where, call, base: f.base, file: f.local, server: f.server, canBoth: f.field === "description" });
  }
  if (parts.tags) out.push({ key: "tags", kind: "tags", where: "tags", call: "the tags", base: null, file: tagsText(parts.tags.local), server: tagsText(parts.tags.server), canBoth: true });
  parts.body.forEach((s, i) => {
    if (s.kind === "conflict")
      out.push({ key: `body-${i}`, kind: "body", where: `line ${s.line + 1}`, call: `line ${s.line + 1}`, base: s.base.length > 0 ? s.base.join("\n") : null, file: s.local.join("\n"), server: s.server.join("\n"), canBoth: true, seg: i });
  });
  return out;
}

/** What a choice makes of a change: a side as it is, both (the file's first), or the person's own text (the server's until they write one). */
export function textOf(c: Change, choices: Choices): string | null {
  const p = choices.pick[c.key];
  if (!p) return null;
  if (p === "file") return c.file;
  if (p === "server") return c.server;
  if (p === "edit") return choices.text[c.key] ?? c.server;
  if (c.kind === "tags") return tagsText(tagsOf(`${c.file}, ${c.server}`));
  return c.kind === "description" ? `${c.file} ${c.server}` : `${c.file}\n${c.server}`;
}

/** The text of a change as the result holds it: a change not yet chosen holds the server's side, which is what agents get until the result is saved. */
const settled = (c: Change, choices: Choices): string => textOf(c, choices) ?? c.server;

/** How many changes touch the same lines, how many were merged by themselves, and on which lines and whose side (for the line under the step's title). */
export function autoMerged(parts: SyncConflictParts): { lines: number[]; sides: Set<"local" | "server" | "both"> } {
  const lines: number[] = [];
  const sides = new Set<"local" | "server" | "both">();
  for (const s of parts.body)
    if (s.kind === "auto") {
      lines.push(s.line + 1);
      sides.add(s.side);
    }
  return { lines, sides };
}

/** The record to save: the draft's resources, and each change as chosen. With the whole result written by hand, the text is that and the fields still follow their choices. */
export function recordOf(draft: SyncRecord, parts: SyncConflictParts, changes: Change[], choices: Choices): SyncRecord {
  const out: SyncRecord = { ...draft };
  for (const c of changes) {
    if (c.kind === "name" || c.kind === "description") out[c.kind] = settled(c, choices);
    else if (c.kind === "type") out.type = settled(c, choices) as SyncRecord["type"];
    else if (c.kind === "tags") out.tags = tagsOf(settled(c, choices));
  }
  if (choices.whole !== null) return { ...out, body: choices.whole };
  const bySeg = new Map(changes.filter((c) => c.seg !== undefined).map((c) => [c.seg!, c]));
  out.body = parts.body.flatMap((s, i) => (s.kind === "conflict" ? settled(bySeg.get(i)!, choices).split("\n") : s.lines)).join("\n");
  return out;
}

/** One line of the result. `open` names the change that goes there and is not chosen yet. */
export interface ResultRow {
  /** The number in the text; a field has none. */
  n: number | null;
  /** The tag in front of it: `Change k` or `Merged by itself`. */
  tag: string | null;
  tone: "plain" | "from" | "auto" | "open";
  text: string;
  open?: number;
}

/** The result line by line: the fields that were in conflict first, then the text. A change not chosen yet is one dashed row that points back to its step. */
export function resultRows(parts: SyncConflictParts, changes: Change[], choices: Choices): ResultRow[] {
  const rows: ResultRow[] = [];
  const index = new Map(changes.map((c, i) => [c.key, i]));
  for (const [i, c] of changes.entries()) {
    if (c.kind === "body") continue;
    const t = textOf(c, choices);
    const label = c.kind === "name" ? "Title" : c.kind === "description" ? "Description" : c.kind === "type" ? "Type" : "Tags";
    rows.push(t === null ? { n: null, tag: null, tone: "open", text: "", open: i } : { n: null, tag: `Change ${i + 1}`, tone: "from", text: `${label}: ${t || "none"}` });
  }
  let ln = 0;
  const bySeg = new Map(changes.filter((c) => c.seg !== undefined).map((c) => [c.seg!, c]));
  parts.body.forEach((s: SyncTextSegment, i) => {
    if (s.kind === "conflict") {
      const c = bySeg.get(i)!;
      const k = index.get(c.key)!;
      const t = textOf(c, choices);
      if (t === null) rows.push({ n: ++ln, tag: null, tone: "open", text: "", open: k });
      else for (const line of t.split("\n")) rows.push({ n: ++ln, tag: `Change ${k + 1}`, tone: "from", text: line });
    } else for (const line of s.lines) rows.push({ n: ++ln, tag: s.kind === "auto" ? "Merged by itself" : null, tone: s.kind === "auto" ? "auto" : "plain", text: line });
  });
  return rows;
}

/** A line the git markers of an unfinished merge would start. */
const MARKER = /^(<{7}|={7}|>{7})/m;

/** Whether any text the person wrote, or the result, still holds a marker. */
export const hasMarker = (changes: Change[], choices: Choices): boolean => {
  if (choices.whole !== null) return MARKER.test(choices.whole);
  return changes.some((c) => choices.pick[c.key] === "edit" && MARKER.test(choices.text[c.key] ?? ""));
};

/** The start of the result as the whole-result textarea first holds it (the board's `mergedText`): the text as the choices make it, and a change not chosen yet is an empty line. */
export function wholeText(parts: SyncConflictParts, changes: Change[], choices: Choices): string {
  const bySeg = new Map(changes.filter((c) => c.seg !== undefined).map((c) => [c.seg!, c]));
  return parts.body.flatMap((s, i) => (s.kind === "conflict" ? (textOf(bySeg.get(i)!, choices) ?? "").split("\n") : s.lines)).join("\n");
}

/** A text split into the words it holds and the whitespace between them, each marked when the side added it (it is not in the text it is compared with). Too large a pair is not marked: the card still shows the text. */
export function wordMarks(base: string, text: string): { text: string; added: boolean }[] {
  const a = base.split(/(\s+)/).filter(Boolean);
  const b = text.split(/(\s+)/).filter(Boolean);
  if (a.length === 0 || (a.length + 1) * (b.length + 1) > 4_000_000) return b.map((w) => ({ text: w, added: false }));
  const w = b.length + 1;
  const t = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  const out: { text: string; added: boolean }[] = [];
  let i = 0;
  let j = 0;
  while (j < b.length) {
    if (i < a.length && a[i] === b[j]) {
      out.push({ text: b[j]!, added: false });
      i++;
      j++;
    } else if (i < a.length && t[(i + 1) * w + j]! >= t[i * w + j + 1]!) i++;
    else {
      out.push({ text: b[j]!, added: /\S/.test(b[j]!) });
      j++;
    }
  }
  return out;
}
