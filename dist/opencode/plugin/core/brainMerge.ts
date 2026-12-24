// The three-way merge of a sync of the brain with a harness's memory files (#1408, SPEC 13.5 "The three-way merge", DECISIONS 80). Pure: it reads nothing and writes nothing, so the reporter merges a local edit
// with the server's version against their common ancestor, and the server makes the draft of a conflict for the console with the same code.
//
// It works field by field. `name`, `description` and `type`: a side that changed a field takes it, both sides changed it to different values is a conflict. `tags`: the base's tags with each side's additions and
// removals applied. `body`: merged by lines against the base, and a change to the same lines or to lines next to each other is a conflict. `resources`: matched by id; a name and a description merge as fields and a
// content as a body; a resource one side removed and the other changed is a conflict, and so are two resources that would end with one name. Two sides that made the same change agree, and are no conflict.
//
// A tag that one side added and the other removed is a conflict in the spec, and cannot happen: a tag one side added is not in the base, so the other side cannot have removed it. A set of tags therefore always
// merges, and `MergeConflict` has no tag case.
import type { SyncRecord, SyncRecordIn } from './brainSync.ts';

/** What a merge finds in conflict, precisely enough for the console to show both sides of it. */
type MergeConflict =
  | { field: 'name' | 'description' | 'type' | 'body' }
  /** A part of one resource, both sides' edits of it differ (`name`, `description`, `content`); `removed` is a resource one side removed and the other changed; `added` is a resource both sides added under one id with different text. */
  | { field: 'resource'; id: string; part: 'name' | 'description' | 'content' | 'removed' | 'added' }
  /** Two resources that would end with one name; `ids` are theirs, and a resource a side added that has no id yet is `new`. */
  | { field: 'resource-name'; name: string; ids: string[] };

export type MergeResult =
  /** A clean merge: the record to write to the file and push with the two parents (the push names the server's version as `version` and the base as `mergedFrom`). */
  | { merged: SyncRecordIn }
  /** The conflicts, and a draft of the merge for the person to edit: each conflicting field takes the server's side, and a conflicting body or content holds both sides between markers. */
  | { conflicts: MergeConflict[]; draft: SyncRecordIn };

/** The three sides of a merge. The local side's new resources have no id yet. */
export interface MergeInput {
  base: SyncRecord;
  local: SyncRecordIn;
  server: SyncRecord;
}

/** A text as a merge compares it: line ends `\n`, and no trailing line end. A body is the same text on a machine that writes CRLF or ends its files with a newline. (`syncNormalizeText` in `brainSync.ts` is the same; no value is imported between these files, because the server compiles them without the extension a plugin needs.) */
function normalize(s: string): string {
  const t = s.replace(/\r\n?/g, '\n');
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) === 10) end--;
  return t.slice(0, end);
}

/** The most cells of the table a diff of two texts fills; a larger pair, after their common start and end are set aside, is one change. The result is a larger conflict and never a wrong merge. */
const DIFF_CELLS_MAX = 4_000_000;

/** One change against the base: its lines `[start, end)` are replaced by `lines` (an insertion has `start === end`). */
interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

/** The changes that make `side` out of `base`, by lines, from a longest common subsequence. */
function hunksOf(base: string[], side: string[]): Hunk[] {
  let head = 0;
  while (head < base.length && head < side.length && base[head] === side[head]) head++;
  let tail = 0;
  while (tail < base.length - head && tail < side.length - head && base[base.length - 1 - tail] === side[side.length - 1 - tail]) tail++;
  const b = base.slice(head, base.length - tail);
  const s = side.slice(head, side.length - tail);
  if (b.length === 0 && s.length === 0) return [];
  const whole = (): Hunk[] => [{ start: head, end: head + b.length, lines: s }];
  if (b.length === 0 || s.length === 0 || (b.length + 1) * (s.length + 1) > DIFF_CELLS_MAX) return whole();
  // The table of common lengths of the tails, filled from the end so that the walk from the start can follow it.
  const w = s.length + 1;
  const t = new Uint32Array((b.length + 1) * w);
  for (let i = b.length - 1; i >= 0; i--) {
    for (let j = s.length - 1; j >= 0; j--) t[i * w + j] = b[i] === s[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!);
  }
  const out: Hunk[] = [];
  let i = 0;
  let j = 0;
  let open: Hunk | null = null;
  const close = (): void => {
    if (open) out.push(open);
    open = null;
  };
  while (i < b.length || j < s.length) {
    if (i < b.length && j < s.length && b[i] === s[j]) {
      close();
      i++;
      j++;
    } else if (j < s.length && (i === b.length || t[i * w + j + 1]! >= t[(i + 1) * w + j]!)) {
      open ??= { start: head + i, end: head + i, lines: [] };
      open.lines.push(s[j]!);
      j++;
    } else {
      open ??= { start: head + i, end: head + i, lines: [] };
      i++;
      open.end = head + i;
    }
  }
  close();
  return out;
}

/** Whether two lists of lines are one text. */
const sameLines = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The lines of `base[from, to)` as one side has them, with that side's hunks in the range applied. */
function region(base: string[], hunks: Hunk[], from: number, to: number): string[] {
  const out: string[] = [];
  let at = from;
  for (const h of hunks) {
    out.push(...base.slice(at, h.start), ...h.lines);
    at = h.end;
  }
  out.push(...base.slice(at, to));
  return out;
}

export interface TextMerge {
  lines: string[];
  /** True when some change of the two sides touched the same or neighbouring lines and differs; the lines then hold both sides between markers. */
  conflict: boolean;
}

/**
 * Merges two edits of one text against their base, by lines. A change of only one side is applied; the same change on both is applied once; changes to different lines, with an unchanged line between them, are
 * both applied; changes to the same lines, or to lines that touch, are a conflict.
 */
export function mergeText(base: string, local: string, server: string): { text: string; conflict: boolean } {
  if (local === server) return { text: local, conflict: false };
  if (local === base) return { text: server, conflict: false };
  if (server === base) return { text: local, conflict: false };
  const r = mergeLines(base.split('\n'), local.split('\n'), server.split('\n'));
  return { text: r.lines.join('\n'), conflict: r.conflict };
}

/** One stretch of a merged text, for the console's change-by-change view of a conflict (#1677). `same` is unchanged on both sides, `auto` a change the merge made by itself (`side` says whose it was, `both` when both made it the same), `conflict` lines both sides changed differently; `line` is its first line in the base (0-based). */
export type TextSegment =
  | { kind: 'same'; lines: string[] }
  | { kind: 'auto'; line: number; side: 'local' | 'server' | 'both'; lines: string[] }
  | { kind: 'conflict'; line: number; base: string[]; local: string[]; server: string[] };

/** The merge of lines as stretches: the one place the clusters are found, so `mergeLines` and the console's chooser can never disagree about what conflicts. */
export function mergeSegments(base: string[], local: string[], server: string[]): TextSegment[] {
  const mine = hunksOf(base, local);
  const theirs = hunksOf(base, server);
  const all = [...mine.map((h) => ({ h, side: 'local' as const })), ...theirs.map((h) => ({ h, side: 'server' as const }))].sort((x, y) => x.h.start - y.h.start || x.h.end - y.h.end);
  const out: TextSegment[] = [];
  const same = (lines: string[]): void => {
    if (lines.length > 0) out.push({ kind: 'same', lines });
  };
  let at = 0;
  let n = 0;
  while (n < all.length) {
    // A cluster: the changes that overlap or touch, one after another.
    const from = all[n]!.h.start;
    let to = all[n]!.h.end;
    const group = [all[n]!];
    n++;
    while (n < all.length && all[n]!.h.start <= to) {
      to = Math.max(to, all[n]!.h.end);
      group.push(all[n]!);
      n++;
    }
    same(base.slice(at, from));
    at = to;
    const a = group.filter((g) => g.side === 'local').map((g) => g.h);
    const c = group.filter((g) => g.side === 'server').map((g) => g.h);
    const ra = region(base, a, from, to);
    const rc = region(base, c, from, to);
    if (c.length === 0) out.push({ kind: 'auto', line: from, side: 'local', lines: ra });
    else if (a.length === 0) out.push({ kind: 'auto', line: from, side: 'server', lines: rc });
    else if (sameLines(ra, rc)) out.push({ kind: 'auto', line: from, side: 'both', lines: rc });
    else out.push({ kind: 'conflict', line: from, base: base.slice(from, to), local: ra, server: rc });
  }
  same(base.slice(at));
  return out;
}

/** The merge of lines: `mergeText` is this for texts. A conflicting stretch is written as both sides between `<<<<<<< local`, `=======` and `>>>>>>> server`. */
export function mergeLines(base: string[], local: string[], server: string[]): TextMerge {
  const out: string[] = [];
  let conflict = false;
  for (const s of mergeSegments(base, local, server)) {
    if (s.kind !== 'conflict') out.push(...s.lines);
    else {
      conflict = true;
      out.push('<<<<<<< local', ...s.local, '=======', ...s.server, '>>>>>>> server');
    }
  }
  return { lines: out, conflict };
}

/** A field of one line: the side that changed it takes it, and two sides that changed it differently are a conflict (the second answer is then `false`, with the server's side as the draft). */
function field<T extends string>(base: T, local: T, server: T): [T, boolean] {
  if (local === server || server === base) return [local, true];
  if (local === base) return [server, true];
  return [server, false];
}

const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

type Resource = { id?: string; name: string; description: string; content: string };

/** Merges the resources: matched by id, their parts as fields and a body, removals against changes, and the names that would clash. */
function mergeResources(base: SyncRecord['resources'], local: SyncRecordIn['resources'], server: SyncRecord['resources'], conflicts: MergeConflict[]): Resource[] {
  const norm = <R extends Resource>(r: R): R => ({ ...r, content: normalize(r.content) });
  const inBase = new Map(base.map((r) => [r.id, norm(r)]));
  const mineById = new Map(local.filter((r) => r.id !== undefined && inBase.has(r.id)).map((r) => [r.id!, norm(r)]));
  const theirsById = new Map(server.map((r) => [r.id, norm(r)]));
  const unchanged = (a: Resource, b: Resource): boolean => a.name === b.name && a.description === b.description && a.content === b.content;
  const out: Resource[] = [];
  // The ones the server has, in its order: its own additions, and the base's resources as each side left them.
  for (const t of server.map((r) => theirsById.get(r.id)!)) {
    const b = inBase.get(t.id!);
    if (!b) {
      // The server added it. A local resource of the same text, new or with this id, is the same resource; one of another text under this id is a conflict.
      const l = local.map(norm).find((r) => r.id === t.id) ?? local.map(norm).find((r) => r.id === undefined && unchanged(r, t));
      if (l && !unchanged(l, t)) conflicts.push({ field: 'resource', id: t.id!, part: 'added' });
      out.push(t);
      continue;
    }
    const l = mineById.get(t.id!);
    if (!l) {
      // The local side removed it: the server's side must not have changed it.
      if (!unchanged(t, b)) conflicts.push({ field: 'resource', id: t.id!, part: 'removed' });
      else continue;
      out.push(t);
      continue;
    }
    const [name, nameOk] = field(b.name, l.name, t.name);
    const [description, descriptionOk] = field(b.description, l.description, t.description);
    const content = mergeText(b.content, l.content, t.content);
    if (!nameOk) conflicts.push({ field: 'resource', id: t.id!, part: 'name' });
    if (!descriptionOk) conflicts.push({ field: 'resource', id: t.id!, part: 'description' });
    if (content.conflict) conflicts.push({ field: 'resource', id: t.id!, part: 'content' });
    out.push({ id: t.id!, name, description, content: content.text });
  }
  // A base resource the server removed: the local side must not have changed it. One it changed stays, as a conflict.
  for (const b of base.map((r) => inBase.get(r.id)!)) {
    const l = mineById.get(b.id!);
    if (theirsById.has(b.id!) || !l) continue;
    if (!unchanged(l, b)) {
      conflicts.push({ field: 'resource', id: b.id!, part: 'removed' });
      out.push(l);
    }
  }
  // The local side's new resources, but not one the server added in the same words.
  for (const l of local.map(norm)) {
    if (l.id !== undefined && (inBase.has(l.id) || theirsById.has(l.id))) continue;
    if (server.some((s) => !inBase.has(s.id) && unchanged(norm(s), l))) continue;
    const { id: _id, ...fresh } = l;
    out.push(fresh);
  }
  // Two resources may not end with one name.
  const names = new Map<string, string[]>();
  for (const r of out) names.set(r.name, [...(names.get(r.name) ?? []), r.id ?? 'new']);
  for (const [name, ids] of names) if (ids.length > 1) conflicts.push({ field: 'resource-name', name, ids });
  return out;
}

/** The three-way merge of a memory's record: the local file's against the server's version, from their common base. */
export function mergeRecords({ base, local, server }: MergeInput): MergeResult {
  const conflicts: MergeConflict[] = [];
  const pick = <T extends string>(name: 'name' | 'description' | 'type', b: T, l: T, s: T): T => {
    const [v, ok] = field(b, l, s);
    if (!ok) conflicts.push({ field: name });
    return v;
  };
  const type = pick('type', base.type, local.type, server.type);
  const name = pick('name', base.name, local.name, server.name);
  const description = pick('description', base.description, local.description, server.description);
  const body = mergeText(normalize(base.body), normalize(local.body), normalize(server.body));
  if (body.conflict) conflicts.push({ field: 'body' });
  // A tag is in the merge when it is in the base and neither side removed it, or a side added it.
  const baseTags = new Set(base.tags);
  const has = (tags: string[], t: string): boolean => tags.includes(t);
  const tags = [...new Set([...base.tags, ...local.tags, ...server.tags])].filter((t) => (baseTags.has(t) ? has(local.tags, t) && has(server.tags, t) : true)).sort(byCodeUnit);
  const resources = mergeResources(base.resources, local.resources, server.resources, conflicts);
  const record: SyncRecordIn = { type, name, description, body: body.text, tags, resources };
  return conflicts.length === 0 ? { merged: record } : { conflicts, draft: record };
}

/** What the console's chooser needs to show a conflict change by change (#1677, SPEC 13.8): the fields both sides changed differently, the tags when there is no base to merge them from, and the body as stretches. */
export interface ConflictParts {
  /** `base` is null when the version both sides were made from was purged: then every field that differs is a change. */
  fields: { field: 'name' | 'description' | 'type'; base: string | null; local: string; server: string }[];
  /** Tags merge on their own whenever there is a base, so this is only set when there is none and the two sides differ. */
  tags: { local: string[]; server: string[] } | null;
  body: TextSegment[];
}

/** The parts of a conflict, from the same rules as `mergeRecords` (a field is a change when `field()` says the two sides disagree). Without a base, every field that differs is a change and the body is one. */
export function conflictParts(base: SyncRecord | null, local: SyncRecordIn, server: SyncRecord): ConflictParts {
  const fields: ConflictParts['fields'] = [];
  for (const f of ['name', 'description', 'type'] as const) {
    if (base ? !field<string>(base[f], local[f], server[f])[1] : local[f] !== server[f]) fields.push({ field: f, base: base ? base[f] : null, local: local[f], server: server[f] });
  }
  const l = normalize(local.body).split('\n');
  const s = normalize(server.body).split('\n');
  if (base) return { fields, tags: null, body: mergeSegments(normalize(base.body).split('\n'), l, s) };
  const tags = local.tags.length === server.tags.length && local.tags.every((t) => server.tags.includes(t)) ? null : { local: [...local.tags], server: [...server.tags] };
  return { fields, tags, body: sameLines(l, s) ? [{ kind: 'same', lines: s }] : [{ kind: 'conflict', line: 0, base: [], local: l, server: s }] };
}
