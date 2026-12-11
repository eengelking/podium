// The references of a memory's text (#1429, SPEC 13.2 and 13.4): file paths, issue and pull request numbers and addresses, derived from the text when a version is saved. An agent never asserts one.
// Nothing here touches a database. The same `normalReference` reads a reference a search requires, so what a person types and what was stored meet in one form.
import type { BrainContent, BrainReference, BrainReferenceKind } from './brainRows.js';

/** The most references a version keeps and the longest one, so the cost of a save and of the index does not grow with the text. */
export const REFERENCES_MAX = 50;
export const REFERENCE_MAX = 500;

/** An address up to a space or a bracket or quote that closes it, and any other run of characters that holds no separator; the address is tried first, so one is never cut into words. */
const PIECE = /https?:\/\/[^\s<>"'`()[\]]+|[^\s<>"'`()[\],;*]+/gi;
const TRAIL = new Set(['.', ',', ';', ':', '!', '?', '*', '_', '}', '{', '|']);
/** `#12`, a path or a file name is anything past a leading `./`, and a `:12` or `:12:3` line suffix is not part of it. */
const ISSUE = /^#(\d{1,7})$/;
const PATH = /^[\w.@~+-]+(?:\/[\w.@~+-]+)+\.[A-Za-z0-9]{1,8}$/;
const FILE = /^[\w@~+-][\w.@~+-]*\.(?:md|mdx|txt|json|jsonc|ya?ml|toml|ini|env|lock|sql|sh|mjs|cjs|jsx|ts|tsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|html|css|scss|vue|svelte|xml|csv|log|conf)$/i;
const LINE_SUFFIX = /(?::\d+){1,2}$/;
const GITHUB_ITEM = /^\/[^/]+\/[^/]+\/(?:issues|pull)\/(\d{1,7})$/;

function trimTail(token: string): string {
  let b = token.length;
  while (b > 0 && TRAIL.has(token[b - 1]!)) b--;
  return token.slice(0, b);
}

function addressOf(token: string): string | null {
  let url: URL;
  try {
    url = new URL(token);
  } catch {
    return null;
  }
  if (url.hostname === '') return null;
  url.hash = '';
  let end = url.pathname.length;
  while (end > 0 && url.pathname[end - 1] === '/') end--;
  const path = url.pathname.slice(0, end);
  return `${url.protocol}//${url.host}${path}${url.search}`;
}

/** One token as the reference it is, or null. The value of an issue is its number without the `#`, a path has no leading `./`, no line suffix and no run of `/`, an address has its scheme and host in lower case and no fragment. */
export function normalReference(raw: string): BrainReference | null {
  let token = trimTail(raw.trim());
  while (token.startsWith('./')) token = token.slice(2);
  if (token === '' || token.length > REFERENCE_MAX) return null;
  if (/^https?:\/\//i.test(token)) {
    const url = addressOf(token);
    return url === null || url.length > REFERENCE_MAX ? null : { kind: 'url', value: url };
  }
  const issue = ISSUE.exec(token);
  if (issue) return { kind: 'issue', value: String(Number(issue[1])) };
  const path = token.replace(LINE_SUFFIX, '').replace(/\/{2,}/g, '/');
  return PATH.test(path) || FILE.test(path) ? { kind: 'path', value: path } : null;
}

/** What a search is given as a required reference, in the form it was stored in. A bare number is an issue, anything else that is not a reference is used as typed and so matches nothing. */
export function requiredReference(raw: string): string {
  const bare = /^\d{1,7}$/.test(raw.trim()) ? `#${raw.trim()}` : raw;
  return normalReference(bare)?.value ?? raw.trim();
}

/**
 * The references a content holds, derived from its name, description, body and every resource's name, description and content (the type and the tags are not text). Each once, in the order first met, at most 50, none
 * longer than 500 characters. An address to an issue or pull request of a repository also gives that number, so a search for `#12` finds it. It reads the text once, so its time grows with the length of the text.
 */
export function referencesOf(c: BrainContent): BrainReference[] {
  const seen = new Set<string>();
  const out: BrainReference[] = [];
  const add = (kind: BrainReferenceKind, value: string): void => {
    if (out.length >= REFERENCES_MAX || seen.has(`${kind} ${value}`)) return;
    seen.add(`${kind} ${value}`);
    out.push({ kind, value });
  };
  const text = [c.name, c.description, c.body, ...c.resources.flatMap((r) => [r.name, r.description, r.content])].join('\n');
  for (const [piece] of text.matchAll(PIECE)) {
    const ref = normalReference(piece);
    if (ref === null) continue;
    add(ref.kind, ref.value);
    if (ref.kind === 'url') {
      const url = new URL(ref.value);
      const item = url.hostname === 'github.com' ? GITHUB_ITEM.exec(url.pathname) : null;
      if (item) add('issue', String(Number(item[1])));
    }
    if (out.length >= REFERENCES_MAX) break;
  }
  return out;
}
