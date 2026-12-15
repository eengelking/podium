// Claude Code's memory format for the shared sync engine (#1409, SPEC 13.5 "The format of a local file"). A memory is a Markdown file of the harness's memory folder (`<config folder>/projects/<project>/memory/`) with
// frontmatter (`name`, `description`, `type`, and `tags` where the file has them) and a body; `MEMORY.md` beside them is the index, one line per file: `- [Title](file.md) — one-line hook`.
//
//  - A file the reporter manages is a top-level `*.md` file whose name is `A-Za-z0-9._-` and starts with a letter or digit, other than `MEMORY.md`. Any other file in the folder is not touched.
//  - Frontmatter the brain does not own is kept and written back as it is (`memoryFrontmatter.ts`); a file it cannot read, or one with no `type` of the four, is `{ ok: false }`.
//  - A new file is named `<normalized-name>.md` and an existing file keeps its name. A new file holds `name`, `description` and `type` at the top level, and `tags: [a, b]` only when the memory has tags.
//  - A memory's resources are files of a folder beside its main file, `<name>.resources/` (for `tabs.md`, `tabs.resources`), one Markdown file each with `name` and `description` frontmatter and the content as the body. Only the
//    main file's own extra frontmatter is kept, a resource file holds nothing else. A file in the folder with no frontmatter is read with its file name as the name.
//  - The index is edited only on the lines whose link target is a managed file. A new memory adds a line at the end unless the index would pass Claude Code's documented limit (200 lines or 25 KB), in which case the
//    file is written and no line is added: the harness would not load the line, and search finds the memory.
//  - `[[name]]` links are extracted for `related` edges. They are never rewritten: a rewrite would make a file differ from the hash both sides agreed on (the engine does not call `rewrite`).
import { syncCleanLine } from '../../core/brainSync.ts';
import type { MemoryFormat, SyncIndexChange, SyncMain, SyncParsed, SyncResourcePart } from '../../core/brainSyncEngineTypes.ts';
import { parseFrontmatter, renderFrontmatter, type FrontmatterKeep } from './memoryFrontmatter.ts';

/** The index's file name, and Claude Code's documented limits for it. */
const INDEX_FILE = 'MEMORY.md';
export const INDEX_MAX_LINES = 200;
export const INDEX_MAX_BYTES = 25_000;

/** The longest hook an index line carries: the line is a pointer, and the memory's own description is in its file. */
const HOOK_MAX = 120;

const MANAGED = /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;

const splitLines = (t: string): string[] => t.match(/[^\n]*\n|[^\n]+/g) ?? [];
const eolOf = (l: string): string => (l.endsWith('\r\n') ? '\r\n' : l.endsWith('\n') ? '\n' : '');
const textOf = (l: string): string => l.slice(0, l.length - eolOf(l).length);

function parse(_fileName: string, text: string): SyncParsed {
  const f = parseFrontmatter(text);
  if (!f || f.type === null) return { ok: false };
  const main: SyncMain = { type: f.type, name: f.name, description: f.description, body: f.body, tags: f.tags };
  return { ok: true, main, keep: f.keep };
}

function render(main: SyncMain, keep: unknown): string {
  return renderFrontmatter(main, (keep as FrontmatterKeep | null) ?? null);
}

/** The bytes a resource file holds: its name and description and, as the body, its content. */
function resourceParse(fileName: string, text: string): SyncResourcePart | null {
  if (!text.startsWith('---') && !text.startsWith('﻿---')) {
    const stem = fileName.slice(fileName.lastIndexOf('/') + 1).replace(/\.md$/, '');
    return { name: stem, description: '', content: text.replace(/\r\n?/g, '\n').replace(/\n+$/, '') };
  }
  const f = parseFrontmatter(text);
  return f ? { name: f.name, description: f.description, content: f.body } : null;
}

/** The line an index holds for a memory. */
function indexLine(fileName: string, main: SyncMain): string {
  const title = syncCleanLine(main.name).replace(/[[\]\\]/g, (c) => `\\${c}`);
  const hook = syncCleanLine(main.description);
  const short = hook.length > HOOK_MAX ? `${hook.slice(0, HOOK_MAX - 1).trimEnd()}…` : hook;
  return `- [${title}](${fileName})${short === '' ? '' : ` — ${short}`}`;
}

/** The file a managed line links to: `- [Title](file.md) ...` (a `-`, `*` or `+` bullet), or null for any other line. */
function targetOf(line: string): string | null {
  const m = /^[ \t]*[-*+][ \t]+\[(?:\\.|[^\]\\])*\]\(([^)\s]+)\)/.exec(textOf(line));
  return m ? m[1]! : null;
}

/** The index after the changes, or null when there is no index and no line to put in one. */
function indexApply(text: string | null, changes: SyncIndexChange[]): string | null {
  let lines = splitLines(text ?? '');
  const eol = lines.length > 0 ? eolOf(lines[0]!) || '\n' : '\n';
  for (const c of changes) {
    const at = lines.flatMap((l, i) => (targetOf(l) === c.fileName ? [i] : []));
    if (c.kind === 'remove') {
      lines = lines.filter((_, i) => !at.includes(i));
      continue;
    }
    const next = indexLine(c.fileName, c.main);
    if (at.length > 0) {
      const first = at[0]!;
      lines = lines.flatMap((l, i) => (i === first ? (textOf(l) === next ? [l] : [`${next}${eolOf(l)}`]) : at.includes(i) ? [] : [l]));
      continue;
    }
    const last = lines.length - 1;
    const fits = lines.length + 1 <= INDEX_MAX_LINES && new TextEncoder().encode(`${lines.join('')}${next}${eol}`).length <= INDEX_MAX_BYTES;
    if (!fits) continue;
    if (last >= 0 && eolOf(lines[last]!) === '') lines[last] = `${lines[last]}${eol}`;
    lines.push(`${next}${eol}`);
  }
  const out = lines.join('');
  return text === null && out === '' ? null : out;
}

/** The names `[[name]]` links in a body hold, each once, in order. `[[name|alias]]` names `name`. */
function extractLinks(body: string): string[] {
  const out: string[] = [];
  for (const m of body.matchAll(/\[\[([^[\]\n]+?)\]\]/g)) {
    const name = m[1]!.split('|')[0]!.trim();
    if (name !== '' && !out.includes(name)) out.push(name);
  }
  return out;
}

/** Claude Code's memory format. */
export const claudeCodeMemoryFormat: MemoryFormat = {
  isManaged: (fileName) => fileName !== INDEX_FILE && MANAGED.test(fileName),
  parse,
  render,
  fileNameFor: (normalized) => `${normalized}.md`,
  resources: {
    dir: (fileName) => `${fileName.replace(/\.md$/, '')}.resources`,
    fileNameFor: (normalized) => `${normalized}.md`,
    parse: resourceParse,
    render: (p) => renderFrontmatter({ name: p.name, description: p.description, type: null, tags: [], body: p.content }, null),
  },
  index: { fileName: INDEX_FILE, apply: indexApply },
  links: { extract: extractLinks },
};
