// The frontmatter of a Claude Code memory file (#1409, SPEC 13.5 "The format of a local file"): a Markdown file that begins with a YAML block between two `---` lines, then the body. Claude Code writes the type either as a
// top-level `type:` key or under a `metadata:` key (`metadata:\n  type: feedback`), and a file may hold any other keys (a session id, a modified time). This reads only the keys the brain owns (`name`, `description`, `type`
// and `tags`), and keeps every other line of the file as it is, so that a file whose owned fields did not change is written back to the same bytes (SPEC: "kept and written back unchanged, never hashed").
//
// It is a reader of the few YAML shapes a memory file has (plain, single-quoted, double-quoted and block scalars, a flow or a block list for `tags`), not a YAML parser. A shape it does not know makes the file unreadable,
// which the engine skips and counts and never rewrites. No Node module is imported.
import { syncCleanLine, syncNormalizeText } from '../../core/brainSync.ts';

/** The four types a memory has. */
const MEMORY_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
type MemoryType = (typeof MEMORY_TYPES)[number];

/** One owned key as the file holds it: its value, the lines it takes (`inner[start, end)`), and the indent of its key line (nested `type` only). */
interface Slot<T> {
  value: T;
  start: number;
  end: number;
  indent: string;
}

/** What `parseFrontmatter` keeps of a file, so that `renderFrontmatter` can write it back with only the owned fields changed. */
export interface FrontmatterKeep {
  bom: string;
  open: string;
  inner: string[];
  close: string;
  /** The text after the closing line, as it was: a blank line, the body and its line ends. */
  body: string;
  /** The body as the record has it (`main.body`), to tell whether it changed. */
  bodyNorm: string;
  eol: string;
  name: Slot<string> | null;
  description: Slot<string> | null;
  type: Slot<string> | null;
  tags: Slot<string[]> | null;
}

export interface Frontmatter {
  name: string;
  description: string;
  type: MemoryType | null;
  tags: string[];
  body: string;
  keep: FrontmatterKeep;
}

/** The characters `.` does not match in a regular expression, and the ones a YAML line cannot hold. */
const isTerminator = (c: string): boolean => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
const hasTerminator = (s: string): boolean => [...s].some(isTerminator);
const isSpace = (c: string): boolean => c === ' ' || c === '\t';
const isKeyStart = (c: string): boolean => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '_';
const isKeyChar = (c: string): boolean => isKeyStart(c) || c === '.' || c === '-';
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The lines of a text, each with its line end (`\n`), the last with none when the text does not end in one. */
export function splitLines(t: string): string[] {
  const out: string[] = [];
  let from = 0;
  while (from < t.length) {
    const at = t.indexOf('\n', from);
    const to = at < 0 ? t.length : at + 1;
    out.push(t.slice(from, to));
    from = to;
  }
  return out;
}

/** The text without the line breaks at its end (`s.replace(/\n+$/, '')`, in one pass). */
export function trimEndNewlines(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '\n') end--;
  return s.slice(0, end);
}

/** The text without a trailing comment: from the whitespace before the first `#` that is preceded by whitespace and followed by no line break (`s.replace(/\s+#.*$/, '')`, in one pass). */
export function stripComment(s: string): string {
  let last = -1;
  for (let i = 0; i < s.length; i++) if (isTerminator(s[i]!)) last = i;
  for (let e = Math.max(last + 1, 1); e < s.length; e++) {
    if (s[e] !== '#' || s[e - 1]!.trim() !== '') continue;
    let start = e - 1;
    while (start > 0 && s[start - 1]!.trim() === '') start--;
    return s.slice(0, start);
  }
  return s;
}

/** A line `key: value` or `key:`: the key and what follows the colon after its blanks (`undefined` when nothing does). Null for any other line (`/^([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/`). */
export function keyLine(t: string): { key: string; value: string | undefined } | null {
  if (t === '' || !isKeyStart(t[0]!)) return null;
  let i = 1;
  while (i < t.length && isKeyChar(t[i]!)) i++;
  const key = t.slice(0, i);
  while (i < t.length && isSpace(t[i]!)) i++;
  if (t[i] !== ':') return null;
  i++;
  if (i === t.length) return { key, value: undefined };
  if (!isSpace(t[i]!)) return null;
  while (i < t.length && isSpace(t[i]!)) i++;
  const value = t.slice(i);
  return hasTerminator(value) ? null : { key, value };
}

/** Whether a block scalar's header is `|` or `>`, an optional `+` or `-`, an optional digit, and then only blanks or a comment (`/^[|>][+-]?[0-9]?\s*(#.*)?$/`). */
export function isBlockHeader(h: string): boolean {
  if (h[0] !== '|' && h[0] !== '>') return false;
  let i = 1;
  if (h[i] === '+' || h[i] === '-') i++;
  if (h[i] !== undefined && h[i]! >= '0' && h[i]! <= '9') i++;
  const rest = h.slice(i).trimStart();
  return rest === '' || (rest[0] === '#' && !hasTerminator(rest));
}

/** A `- item` line of a block list: what follows the dash and its blanks, or null (`/^[ \t]*-[ \t]+(.*)$/`). */
export function listItem(t: string): string | null {
  let i = 0;
  while (i < t.length && isSpace(t[i]!)) i++;
  if (t[i] !== '-' || !isSpace(t[i + 1] ?? '')) return null;
  i++;
  while (i < t.length && isSpace(t[i]!)) i++;
  const value = t.slice(i);
  return hasTerminator(value) ? null : value;
}

const eolOf = (l: string): string => (l.endsWith('\r\n') ? '\r\n' : l.endsWith('\n') ? '\n' : '');
const textOf = (l: string): string => l.slice(0, l.length - eolOf(l).length);
const isBlank = (l: string): boolean => textOf(l).trim() === '';
const isIndented = (l: string): boolean => /^[ \t]/.test(l) && !isBlank(l);

const COMMENT_AFTER = /^\s*(#.*)?$/;

/** The text of a double- or single-quoted scalar at the start of `v`, and what follows it; null when it is not closed or not valid. */
function quoted(v: string): { text: string; rest: string } | null {
  const q = v[0];
  if (q === '"') {
    for (let i = 1; i < v.length; i++) {
      if (v[i] === '\\') i++;
      else if (v[i] === '"') {
        try {
          return { text: JSON.parse(v.slice(0, i + 1)) as string, rest: v.slice(i + 1) };
        } catch {
          return null;
        }
      }
    }
    return null;
  }
  let out = '';
  for (let i = 1; i < v.length; i++) {
    if (v[i] !== "'") out += v[i];
    else if (v[i + 1] === "'") {
      out += "'";
      i++;
    } else return { text: out, rest: v.slice(i + 1) };
  }
  return null;
}

/** A block scalar's lines (`|` keeps line ends, `>` folds them), without the indent of its first line. */
function block(header: string, lines: string[]): string | null {
  if (!isBlockHeader(header)) return null;
  const texts = lines.map(textOf);
  const first = texts.find((t) => t.trim() !== '');
  if (first === undefined) return '';
  const indent = /^[ \t]*/.exec(first)![0].length;
  const cut = texts.map((t) => (t.trim() === '' ? '' : t.slice(indent)));
  if (header[0] === '|') return trimEndNewlines(cut.join('\n'));
  let out = '';
  for (const t of cut) out += t === '' ? '\n' : out === '' || out.endsWith('\n') ? t : ` ${t}`;
  return trimEndNewlines(out);
}

/** A scalar value: `first` is what follows the key's colon on its line and `rest` the lines that continue it. Null for a shape this does not read. */
function scalar(first: string, rest: string[]): string | null {
  const v = first.trim();
  if (v[0] === '|' || v[0] === '>') return block(v, rest);
  if (v[0] === '"' || v[0] === "'") {
    const q = quoted(v);
    return q && COMMENT_AFTER.test(q.rest) && rest.every(isBlank) ? q.text : null;
  }
  if (/^[[{&*!%@`]/.test(v)) return null;
  const head = v.startsWith('#') ? '' : stripComment(v).trim();
  const cont = rest.map((l) => textOf(l).trim()).filter((t) => t !== '' && !t.startsWith('#'));
  return [head, ...cont].filter((t) => t !== '').join(' ');
}

/** `tags`: a flow list on the key's line (`[a, "b c"]`), or a block list of `- item` lines. Null for another shape. */
function list(first: string, rest: string[]): string[] | null {
  const v = stripComment(first).trim();
  if (v === '') {
    const out: string[] = [];
    for (const l of rest) {
      if (isBlank(l)) continue;
      const text = listItem(textOf(l));
      const item = text === null ? null : scalar(text, []);
      if (item === null) return null;
      out.push(item);
    }
    return out;
  }
  if (!v.startsWith('[') || !v.endsWith(']') || rest.length > 0) return null;
  const out: string[] = [];
  let s = v.slice(1, -1).trim();
  while (s !== '') {
    let item: string;
    if (s[0] === '"' || s[0] === "'") {
      const q = quoted(s);
      if (!q) return null;
      item = q.text;
      s = q.rest.trim();
      if (s !== '' && !s.startsWith(',')) return null;
    } else {
      const at = s.indexOf(',');
      item = (at < 0 ? s : s.slice(0, at)).trim();
      s = at < 0 ? '' : s.slice(at);
      if (/[[\]{}]/.test(item)) return null;
    }
    out.push(item);
    s = s.replace(/^,\s*/, '');
  }
  return out;
}

/** A key's lines: its own and the ones that continue it (indented, or a `- item` at the margin, with blank lines only before another of these). */
function spanEnd(inner: string[], i: number): number {
  let end = i + 1;
  for (let j = i + 1; j < inner.length; j++) {
    const l = inner[j]!;
    if (isIndented(l) || /^-([ \t]|$)/.test(textOf(l))) end = j + 1;
    else if (!isBlank(l)) break;
  }
  return end;
}

/**
 * Reads a memory file. Null when it has no frontmatter, the block is not closed, an owned key appears twice or has a shape this does not read, or `name` is missing. A missing `description` is empty, and a `type` that is
 * missing or not one of the four is null (the format decides what that means).
 */
export function parseFrontmatter(text: string): Frontmatter | null {
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const lines = splitLines(text.slice(bom.length));
  if (lines.length < 2 || !/^---[ \t]*$/.test(textOf(lines[0]!))) return null;
  const closeAt = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)[ \t]*$/.test(textOf(l)));
  if (closeAt < 0) return null;
  const inner = lines.slice(1, closeAt);
  const slots: Record<'name' | 'description' | 'type' | 'tags', Slot<unknown> | null> = { name: null, description: null, type: null, tags: null };
  let nestedType: Slot<string> | null = null;
  let i = 0;
  while (i < inner.length) {
    const m = keyLine(textOf(inner[i]!));
    if (!m) {
      i++;
      continue;
    }
    const key = m.key;
    const end = spanEnd(inner, i);
    const rest = inner.slice(i + 1, end);
    if (key === 'metadata' && (m.value ?? '').trim() === '') {
      const kid = rest.find((l) => !isBlank(l));
      const indent = kid ? /^[ \t]*/.exec(kid)![0] : '';
      for (let j = i + 1; j < end && indent !== ''; j++) {
        const t = textOf(inner[j]!);
        const km = t.startsWith(indent) && !/^[ \t]/.test(t.slice(indent.length)) ? keyLine(t.slice(indent.length)) : null;
        if (km?.key !== 'type') continue;
        const value = scalar(km.value ?? '', []);
        if (value === null) return null;
        nestedType = { value, start: j, end: j + 1, indent };
      }
    } else if (key === 'name' || key === 'description' || key === 'type' || key === 'tags') {
      if (slots[key]) return null;
      const value = key === 'tags' ? list(m.value ?? '', rest) : scalar(m.value ?? '', rest);
      if (value === null) return null;
      slots[key] = { value, start: i, end, indent: '' };
    }
    i = end;
  }
  const name = slots.name as Slot<string> | null;
  if (!name || syncCleanLine(name.value) === '') return null;
  const type = (slots.type as Slot<string> | null) ?? nestedType;
  const raw = lines.slice(closeAt + 1).join('');
  const body = syncNormalizeText(raw.replace(/^\r?\n/, ''));
  const description = slots.description as Slot<string> | null;
  const tags = slots.tags as Slot<string[]> | null;
  const typeValue = type?.value.trim() ?? '';
  return {
    name: name.value,
    description: description?.value ?? '',
    type: (MEMORY_TYPES as readonly string[]).includes(typeValue) ? (typeValue as MemoryType) : null,
    tags: tags?.value ?? [],
    body,
    keep: { bom, open: lines[0]!, inner, close: lines[closeAt]!, body: raw, bodyNorm: body, eol: eolOf(lines[0]!) || '\n', name, description, type, tags },
  };
}

const RESERVED = /^(true|false|null|yes|no|on|off|y|n)$/i;

/** A value as one YAML scalar: plain when that reads back as the same text, else double-quoted. */
export function yamlScalar(v: string, inList = false): string {
  return (inList ? /^[A-Za-z][A-Za-z0-9 ._()/+-]*$/ : /^[A-Za-z][A-Za-z0-9 ,._()/+-]*$/).test(v) && !v.endsWith(' ') && !RESERVED.test(v) ? v : JSON.stringify(v);
}

const yamlList = (tags: string[]): string => `[${tags.map((t) => yamlScalar(t, true)).join(', ')}]`;

/** The fields a file is written with. `type` is one of the four. */
export interface FrontmatterFields {
  name: string;
  description: string;
  type: MemoryType | null;
  tags: string[];
  body: string;
}

const sameLine = (a: string, b: string): boolean => syncCleanLine(a) === syncCleanLine(b);
const sameTags = (a: string[], b: string[]): boolean => {
  const norm = (t: string[]) => [...new Set(t.map((x) => syncCleanLine(x).toLowerCase()))].sort(byCodeUnit).join('\n');
  return norm(a) === norm(b);
};

/**
 * The text of a file. With `keep`, from the file this replaces: every line is the file's own except the owned keys whose value changed and a body that changed, so a file nothing changed in is written back to the same
 * bytes. With none, a new file: `name`, `description`, `type` and, when it has tags, `tags`, all at the top level.
 */
export function renderFrontmatter(f: FrontmatterFields, keep: FrontmatterKeep | null): string {
  const eol = keep?.eol ?? '\n';
  if (!keep) {
    const head = [`name: ${yamlScalar(f.name)}`, `description: ${yamlScalar(f.description)}`, ...(f.type ? [`type: ${f.type}`] : []), ...(f.tags.length > 0 ? [`tags: ${yamlList(f.tags)}`] : [])];
    return `---${eol}${head.join(eol)}${eol}---${eol}${f.body === '' ? '' : `${eol}${f.body}${eol}`}`;
  }
  const edits: { start: number; end: number; lines: string[] }[] = [];
  const append: string[] = [];
  const line = (indent: string, key: string, value: string) => `${indent}${key}: ${value}${eol}`;
  const edit = <T>(slot: Slot<T> | null, key: string, same: boolean, text: string | null) => {
    if (slot && same) return;
    if (slot) edits.push({ start: slot.start, end: slot.end, lines: text === null ? [] : [line(slot.indent, key, text)] });
    else if (text !== null) append.push(line('', key, text));
  };
  edit(keep.name, 'name', keep.name !== null && sameLine(keep.name.value, f.name), yamlScalar(f.name));
  edit(keep.description, 'description', sameLine(keep.description?.value ?? '', f.description), f.description === '' ? null : yamlScalar(f.description));
  edit(keep.type, 'type', keep.type !== null && keep.type.value.trim() === f.type, f.type);
  edit(keep.tags, 'tags', sameTags(keep.tags?.value ?? [], f.tags), f.tags.length === 0 ? null : yamlList(f.tags));
  const out: string[] = [];
  let at = 0;
  while (at < keep.inner.length) {
    const e = edits.find((x) => x.start === at);
    if (e) {
      out.push(...e.lines);
      at = e.end;
    } else {
      out.push(keep.inner[at]!);
      at++;
    }
  }
  out.push(...append);
  const tail = f.body === keep.bodyNorm ? keep.body : f.body === '' ? '' : `${eol}${f.body.replace(/\n/g, eol)}${eol}`;
  const close = tail !== '' && eolOf(keep.close) === '' ? `${keep.close}${eol}` : keep.close;
  return `${keep.bom}${keep.open}${out.join('')}${close}${tail}`;
}
