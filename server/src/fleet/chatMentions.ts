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
 * An @ that does not follow a word character or another @: the start of a mention. It decides which `@` is a mention and its name. Where it ends a machine can be short of
 * what was typed (it gives back a `-2` to end before an @), so the machine and the id are read from the whole run typed instead (`addressAt`, #1157).
 */
const MENTION = new RegExp(`(?<![\\w.@-])@(${WORD})(?:@(${WORD})(?:#([A-Za-z0-9_-]+))?)?(?![\\w@])`, 'g');
/** An address the word-by-word reading takes as it is, so it needs no reading whole. */
const PLAIN_ADDRESS = new RegExp(`^${WORD}@${WORD}$`);
/** The run of name, machine and id characters at a place, maybe empty. */
const RUN = /[A-Za-z0-9._-]*/y;

/** A name or location without the full stop or dash a sentence ends on. */
const trimEnd = (s: string): string => {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === '-')) end--;
  return s.slice(0, end);
};

/** A known address as a pattern: its characters literally, case aside, and a run of spaces as any run of spaces, as `nameKey` folds them. */
const literal = (address: string): string => address.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`).replaceAll(/ +/g, ' +');

const runAt = (text: string, at: number): string => {
  RUN.lastIndex = at;
  return (RUN.exec(text) ?? [''])[0];
};

/**
 * The address `@name@…` whose machine starts at `at`, and where it ends, or null when nothing of a machine is there. The machine is the whole run typed, less the stops a
 * sentence ends on, so one that goes on (`mac-2`, `mac.local`, `mac.Then`) is that machine, which names no one, and never the shorter one it starts with (#1157). A known
 * machine that is no single run (one with a space) is taken as it is where only those stops follow it. The id is the whole run after a `#` the same way: `#12.` is 12, `#ab.cd` names no one.
 */
function addressAt(text: string, at: number, name: string, machines: readonly string[] = []): { m: ParsedMention; end: number } | null {
  let location = '';
  for (const machine of machines) {
    const typed = new RegExp(String.raw`(?:${literal(machine)})(?=[.-]*(?![A-Za-z0-9._-]))`, 'iy');
    typed.lastIndex = at;
    location = typed.exec(text)?.[0] ?? '';
    if (location) break;
  }
  location ||= trimEnd(runAt(text, at));
  if (!location) return null;
  let end = at + location.length;
  end += runAt(text, end).length;
  // A `#` with no id after it is no part of the address and stays in the text, so an `@` typed right after it (`…#@Tester@box`) is still a mention.
  const run = text[end] === '#' ? runAt(text, end + 1) : '';
  const id = trimEnd(run) || null;
  if (id) end += 1 + run.length;
  return { m: { kind: 'address', name, location, id, typed: `${name}@${location}${id ? `#${id}` : ''}` }, end };
}

/**
 * Each `@` of a known name that the word-by-word reading cannot take (one with a space), longest first so a longer name wins over one it starts with, read whole with the
 * machine typed after it, which may name no one; and the text with each found one blanked out (same length, so the places of the rest hold).
 * The char before a found one is never a name character (the lookbehind), so no word-by-word run reaches into a blank. A name is only read whole
 * where an @ starts it and an @ and a machine follow it.
 */
function wholeAddresses(text: string, known: readonly string[]): { hits: { at: number; m: ParsedMention }[]; rest: string } {
  const hits: { at: number; m: ParsedMention }[] = [];
  let rest = text;
  const names = new Map<string, { name: string; machines: string[] }>();
  for (const address of known.map((k) => k.trim())) {
    const at = address.lastIndexOf('@');
    if (at <= 0 || PLAIN_ADDRESS.test(address)) continue;
    const key = address.slice(0, at).toLowerCase().replaceAll(/ +/g, ' ');
    const entry = names.get(key) ?? { name: address.slice(0, at), machines: [] };
    entry.machines.push(address.slice(at + 1));
    names.set(key, entry);
  }
  for (const { name, machines } of [...names.values()].sort((a, b) => b.name.length - a.name.length)) {
    machines.sort((a, b) => b.length - a.length);
    const found: { at: number; end: number }[] = [];
    for (const hit of rest.matchAll(new RegExp(String.raw`(?<![\w.@-])@(${literal(name)})@`, 'gi'))) {
      const read = addressAt(rest, hit.index + hit[0].length, hit[1]!, machines);
      if (!read) continue;
      hits.push({ at: hit.index, m: read.m });
      found.push({ at: hit.index, end: read.end });
    }
    // Blanked with dashes, which no mention starts after, so an `@` typed right after it (`…@mac--@x`) is still no mention.
    for (const f of found) rest = rest.slice(0, f.at) + '-'.repeat(f.end - f.at) + rest.slice(f.end);
  }
  return { hits, rest };
}

/** The mention one word-by-word match in `text` is, or null for an `@` with nothing after it. */
function wordMention(hit: RegExpExecArray, text: string): ParsedMention | null {
  const name = trimEnd(hit[1] ?? '');
  if (!name) return null;
  if (hit[2] === undefined) {
    const word = name.toLowerCase();
    if (word === 'group') return { kind: 'group', typed: 'group' };
    if (word === 'everyone') return { kind: 'everyone', typed: 'everyone' };
    return { kind: 'plain', name, typed: name };
  }
  // The machine starts after the `@`, the name as typed and the second `@`.
  return addressAt(text, hit.index + 2 + hit[1]!.length, name)?.m ?? null;
}

/** The mentions in `text`, each once, in the order typed. `known` is the `name@location` of each agent and person the place can address. */
export function parseMentions(text: string, known: readonly string[] = []): ParsedMention[] {
  const { hits, rest } = wholeAddresses(text, known);
  for (const hit of rest.matchAll(MENTION)) {
    const m = wordMention(hit, rest);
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
