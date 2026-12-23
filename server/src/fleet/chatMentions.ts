// Reading `@` mentions out of a Chat message (#1034). Pure. A mention is `@name@location` (one agent or person; `location` is a machine, or
// `console` for a person) with an optional `#id` to tell same-named agents apart, `@group`, `@everyone`, or a plain `@Name` the server
// resolves when only one agent or person has that name. An address in the middle of a word (an email) is not a mention.
// A name may have spaces in it (a title the harness set, `/podium name`, "Tester 2" for a second agent of one name, a person called Maya Kim), and the @ list
// types it whole, which the word-by-word reading cannot take (#1157). So the caller passes the addresses the place knows, and those are read whole first.

export type ParsedMention =
  | { kind: 'address'; name: string; location: string; id: string | null; typed: string }
  | { kind: 'plain'; name: string; typed: string }
  | { kind: 'group'; typed: 'group' }
  | { kind: 'everyone'; typed: 'everyone' };

const WORD = '[A-Za-z0-9._-]+';
/**
 * The end of a mention: nothing of a word, an @ or a # follows it, and neither does a run of full stops or dashes that one of those follows. So a sentence may end on `.`
 * or `--` after a mention, but `@a@mac-2` or `@a@mac.local` is never read as `@a@mac` (#1157), and an id with more after it is never dropped or cut short.
 */
const END = String.raw`(?![\w@#]|[.-]+[\w@#])`;
/** `#id` after the location, its run taken whole by a lookahead (which is never backtracked into), so it cannot give back a dash to end on early. `n` is its group. */
const ID = (n: number): string => `(?:#(?=([A-Za-z0-9_-]+))\\${n})?`;
/** An @ that does not follow a word character or another @: the start of a mention. Each run is taken whole, the same way as the id, and the reading stays linear. */
const MENTION = new RegExp(String.raw`(?<![\w.@-])@(?=(${WORD}))\1(?:@(?=(${WORD}))\2${ID(3)})?${END}`, 'g');
/** An address the word-by-word reading takes as it is, so it needs no reading whole. */
const PLAIN_ADDRESS = new RegExp(`^${WORD}@${WORD}$`);

/** A name or location without the full stop or dash a sentence ends on. */
const trimEnd = (s: string): string => {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === '-')) end--;
  return s.slice(0, end);
};

/** A known address as a pattern: its characters literally, case aside, and a run of spaces as any run of spaces, as `nameKey` folds them. */
const literal = (address: string): string => address.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll(/ +/g, ' +');

/**
 * Each `@` of a known address that the word-by-word reading cannot take, longest first so a longer name wins over one it starts with, and the text with each found
 * one blanked out (same length, so the places of the rest hold). An address is only read whole where an @ starts it and nothing of a word follows it.
 */
function wholeAddresses(text: string, known: readonly string[]): { hits: { at: number; m: ParsedMention }[]; rest: string } {
  const hits: { at: number; m: ParsedMention }[] = [];
  let rest = text;
  const spaced = [...new Set(known.map((k) => k.trim()))].filter((k) => k.lastIndexOf('@') > 0 && !PLAIN_ADDRESS.test(k)).sort((a, b) => b.length - a.length);
  for (const address of spaced) {
    const at = address.lastIndexOf('@');
    const found = new RegExp(String.raw`(?<![\w.@-])@(${literal(address.slice(0, at))})@(${literal(address.slice(at + 1))})${ID(3)}${END}`, 'gi');
    for (const hit of rest.matchAll(found)) {
      const name = hit[1]!;
      const location = hit[2]!;
      const id = hit[3] === undefined ? null : trimEnd(hit[3]) || null;
      hits.push({ at: hit.index, m: { kind: 'address', name, location, id, typed: `${name}@${location}${id ? `#${id}` : ''}` } });
    }
    rest = rest.replaceAll(found, (s) => ' '.repeat(s.length));
  }
  return { hits, rest };
}

/** The mention one word-by-word match is, or null for an `@` with nothing after it. */
function wordMention(hit: RegExpMatchArray): ParsedMention | null {
  const name = trimEnd(hit[1] ?? '');
  const where = hit[2] === undefined ? null : trimEnd(hit[2]);
  if (!name) return null;
  if (where === null) {
    const word = name.toLowerCase();
    if (word === 'group') return { kind: 'group', typed: 'group' };
    if (word === 'everyone') return { kind: 'everyone', typed: 'everyone' };
    return { kind: 'plain', name, typed: name };
  }
  if (!where) return null;
  const id = hit[3] === undefined ? null : trimEnd(hit[3]) || null;
  return { kind: 'address', name, location: where, id, typed: `${name}@${where}${id ? `#${id}` : ''}` };
}

/** The mentions in `text`, each once, in the order typed. `known` is the `name@location` of each agent and person the place can address. */
export function parseMentions(text: string, known: readonly string[] = []): ParsedMention[] {
  const { hits, rest } = wholeAddresses(text, known);
  for (const hit of rest.matchAll(MENTION)) {
    const m = wordMention(hit);
    if (m) hits.push({ at: hit.index, m });
  }
  const out: ParsedMention[] = [];
  const seen = new Set<string>();
  for (const { m } of hits.sort((a, b) => a.at - b.at)) {
    const key = m.typed.toLowerCase().replaceAll(/ +/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}
