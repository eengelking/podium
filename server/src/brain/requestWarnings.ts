// What a request's text is warned about before it is sent and before it is approved (#1404, SPEC 13.3, the board of the project requests): a network address or a home folder path in it. Everyone in a project
// reads a project memory and so do their agents, so the person is asked to check. The warning blocks nothing, and holds a short excerpt of each finding and its line, which is the text the reader of the request may read already.
import type { BrainContentIn } from '../storage/brainRows.js';

export type WarningKind = 'address' | 'path';
export interface RequestWarning {
  kind: WarningKind;
  /** The text found, cut to `EXCERPT_MAX` characters. */
  value: string;
  /** The line of the field it was found on, from 1. */
  line: number;
  field: 'name' | 'description' | 'body' | 'tags' | 'resources';
}

/** The fields a warning reads. */
export type TextFields = Pick<BrainContentIn, 'name' | 'description' | 'body' | 'tags' | 'resources'>;

const EXCERPT_MAX = 80;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
/** A dotted address of four octets that is not part of a longer run of numbers, so a version of three parts or a longer dotted number is not one. */
const ADDRESS = new RegExp(`(?<![\\d.])${OCTET}(?:\\.${OCTET}){3}(?![\\d]|\\.\\d)`, 'g');
/** A home folder: `/Users/<name>/...`, `/home/<name>/...` or `C:\Users\<name>\...`, to the end of the path. */
const PATH = /(?:\/(?:Users|home)\/[^\s/'"`<>)]+(?:\/[^\s'"`<>)]*)?|[A-Za-z]:\\Users\\[^\s\\'"`<>)]+(?:\\[^\s'"`<>)]*)?)/g;

const cut = (s: string): string => (s.length > EXCERPT_MAX ? s.slice(0, EXCERPT_MAX) : s);

/** A path ends where the sentence does: the full stop, comma, semicolon or colon after it is not part of it. A loop, not a pattern, so a long run of them costs one pass. */
function withoutTrailingPunctuation(s: string): string {
  let end = s.length;
  while (end > 0 && '.,;:'.includes(s.charAt(end - 1))) end--;
  return s.slice(0, end);
}

function scan(field: RequestWarning['field'], text: string, out: RequestWarning[]): void {
  text.split('\n').forEach((line, i) => {
    const found: { kind: WarningKind; at: number; value: string }[] = [];
    for (const m of line.matchAll(PATH)) found.push({ kind: 'path', at: m.index, value: withoutTrailingPunctuation(m[0]) });
    for (const m of line.matchAll(ADDRESS)) found.push({ kind: 'address', at: m.index, value: m[0] });
    found.sort((a, b) => a.at - b.at);
    for (const f of found) out.push({ kind: f.kind, value: cut(f.value), line: i + 1, field });
  });
}

/** What the text holds that a person should check before it goes to a project, in the order it is found: field by field, line by line. */
export function warningsOf(c: TextFields): RequestWarning[] {
  const out: RequestWarning[] = [];
  scan('name', c.name, out);
  scan('description', c.description, out);
  scan('body', c.body, out);
  scan('tags', c.tags.join('\n'), out);
  scan('resources', c.resources.map((r) => `${r.name}\n${r.description}\n${r.content}`).join('\n'), out);
  return out;
}

/** The findings by kind, for a list that shows no text. */
export function warningCounts(w: readonly RequestWarning[]): Record<WarningKind, number> {
  return { address: w.filter((x) => x.kind === 'address').length, path: w.filter((x) => x.kind === 'path').length };
}
