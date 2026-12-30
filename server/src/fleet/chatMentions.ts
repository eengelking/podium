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
 * An @ that does not follow a word character or another @, and the name after it: the start of a mention. With a second @ it is an address, whose machine and id are read from
 * the whole run typed (`addressAt`, #1157, #1761).
 */
const MENTION = new RegExp(`(?<![\\w.@-])@(${WORD})(?:(@)|(?![\\w@]))`, 'g');
/** What a machine typed with no spaced name before it starts with. */
const WORD_START = /^[A-Za-z0-9._-]/;
/** The stops a sentence ends on, as a run. */
const STOPS = /[.-]*/y;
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
 * What a machine or an id goes on with: any letter, digit or mark, a full stop, `_`, a hyphen of any kind (a non-breaking one too, but not the dashes a sentence uses), an
 * invisible character, and `:`, `/`, `\` or `+` with a letter or digit after it. So `macé` and `mac:2` are those, which name no one, and never `mac` (#1761).
 */
const GOES_ON = /(?:[\p{L}\p{M}\p{N}\p{Cf}._\-\u2010-\u2012\u2212\uFE63\uFF0D]|[:/\\+](?=[\p{L}\p{N}]))*/uy;
/** The run of anything but a space, for what is typed straight on after an address. */
const UNSPACED = /\S*/y;

const stickyAt = (pattern: RegExp, text: string, at: number): string => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0] ?? '';
};

/** Each known machine as a pattern, longest first. */
const machinePatterns = (machines: readonly string[]): RegExp[] => [...machines].sort((a, b) => b.length - a.length).map((m) => new RegExp(literal(m), 'iy'));

/**
 * The address `@name@…` whose machine starts at `at`, and where it ends, or null when nothing of a machine is there. The machine is the longest known one typed there (which
 * may have a space) and whatever it goes on with, else the whole run typed, less the stops a sentence ends on. So one that goes on (`mac-2`, `mac.local`, `mac.Then`) is that
 * machine, which names no one, and never the shorter one it starts with (#1157, #1761). The id is the whole run after a `#` the same way: `#12.` is 12, `#ab.cd` names no one.
 */
function addressAt(text: string, at: number, name: string, machines: readonly RegExp[] = []): { m: ParsedMention & { kind: 'address' }; end: number } | null {
  let known = '';
  for (const machine of machines) {
    known = stickyAt(machine, text, at);
    if (known) break;
  }
  const more = stickyAt(GOES_ON, text, at + known.length);
  const location = known + trimEnd(more);
  if (!location) return null;
  let end = at + known.length + more.length;
  // A `#` with no id after it is no part of the address and stays in the text, so an `@` typed right after it (`…#@Tester@box`) is still a mention.
  const run = text[end] === '#' ? stickyAt(GOES_ON, text, end + 1) : '';
  const id = trimEnd(run) || null;
  if (id) end += 1 + run.length;
  return { m: { kind: 'address', name, location, id, typed: `${name}@${location}${id ? `#${id}` : ''}` }, end };
}

const nowhere = (name: string, location: string): ParsedMention => ({ kind: 'address', name, location, id: null, typed: `${name}@${location}` });

/** Where the address read at `from` stops being typed, before the stops a sentence ends on. */
const typedEndOf = (from: number, { location, id }: ParsedMention & { kind: 'address' }): number => from + location.length + (id ? id.length + 1 : 0);

interface Hit {
  at: number;
  m: ParsedMention;
}
/** A mention read whole, and how much of the text it took. */
interface Whole {
  hits: Hit[];
  end: number;
}

/** What follows an `@name@` with no machine: the end, a space or the punctuation of a sentence. */
const NOTHING_TYPED = /[.-]*(?=$|[\s,;:!?)])/y;
/** The quotes, brackets and formatting marks that may be typed round a machine. */
const WRAPPING = /["'“”‘’«»*_~`()[\]{}<>]*/y;

/** What the known spaced name at `at`, with the second `@` just before `from`, reads as. */
function knownAt(text: string, at: number, from: number, name: string, machines: readonly RegExp[]): Whole {
  const read = addressAt(text, from, name, machines);
  // No machine typed, whatever follows: an address that names no one (#1761, #1834).
  if (!read) return { hits: [{ at, m: nowhere(name, '') }], end: from };
  const { location } = read.m;
  const isKnown = machines.some((m) => stickyAt(m, text, from).length === location.length);
  // A name that ends in a bracket or the like, run into the next mention (`@Fix (a)@Tester@box`): the name alone, and the next one is read as usual (#1761).
  const next = !isKnown && (text[read.end] === '@' || /^(?:group|everyone)$/i.test(location));
  // The bracket stays in the text: the next `@` starts a mention only after a character like it.
  if (next && !/[\w.@-]$/.test(name)) return { hits: [{ at, m: { kind: 'plain', name, typed: name } }], end: from - 2 };
  // Straight into: stops between the machine and the `@` (`mac--@x`) end the address.
  const typedEnd = typedEndOf(from, read.m);
  if (text[typedEnd] !== '@') return { hits: [{ at, m: read.m }], end: read.end };
  return ranOn(text, at, from, typedEnd, name);
}

/** An address typed straight into another `@` is not one anybody has, so it names no one and never falls back to everyone the message is for (#1761). */
function ranOn(text: string, at: number, from: number, typedEnd: number, name: string): Whole {
  const tail = stickyAt(UNSPACED, text, typedEnd);
  return { hits: [{ at, m: nowhere(name, text.slice(from, typedEnd) + tail) }], end: typedEnd + tail.length };
}

/** Each mention in `found` blanked out of `text`, at the same length so the places of the rest hold. Dashes, which no mention starts after, so `…@mac--@x` is still no mention. */
function blank(text: string, found: readonly { at: number; end: number }[]): string {
  const parts: string[] = [];
  let done = 0;
  for (const f of found) {
    parts.push(text.slice(done, f.at), '-'.repeat(f.end - f.at));
    done = f.end;
  }
  parts.push(text.slice(done));
  return parts.join('');
}

/**
 * Each `@` of a known name that the word-by-word reading cannot take (one with a space), longest first so a longer name wins over one it starts with, read whole with the
 * machine typed after it, which may name no one; and the text with each found one blanked out.
 * The char before a found one is never a name character (the lookbehind), so no word-by-word run reaches into a blank. A name is only read whole
 * where an @ starts it and an @ follows it.
 */
function wholeAddresses(text: string, known: readonly string[]): { hits: Hit[]; rest: string } {
  const hits: Hit[] = [];
  let rest = text;
  const names = new Map<string, { name: string; machines: string[] }>();
  for (const address of known.map((k) => k.trim())) {
    const at = address.lastIndexOf('@');
    if (at <= 0 || PLAIN_ADDRESS.test(address)) continue;
    const key = address.slice(0, at).toLowerCase().replaceAll(/ +/g, ' ');
    const entry = names.get(key) ?? { name: address.slice(0, at), machines: [] };
    // A stored address with no machine (`name@`) is a name to read whole, and no machine to match.
    if (address.length > at + 1) entry.machines.push(address.slice(at + 1));
    names.set(key, entry);
  }
  for (const { name, machines } of [...names.values()].sort((a, b) => b.name.length - a.name.length)) {
    const patterns = machinePatterns(machines);
    const found: { at: number; end: number }[] = [];
    let done = 0;
    for (const hit of rest.matchAll(new RegExp(String.raw`(?<![\w.@-])@(${literal(name)})@`, 'gi'))) {
      if (hit.index < done) continue;
      const read = knownAt(rest, hit.index, hit.index + hit[0].length, hit[1]!, patterns);
      if (!read) continue;
      hits.push(...read.hits);
      found.push({ at: hit.index, end: read.end });
      done = read.end;
    }
    rest = blank(rest, found);
  }
  return { hits, rest };
}

/**
 * `@several words@`: a name with a space that may not be one the place knows. The words hold no `@`, none ends a sentence, and the last ends as a name does. It reads no
 * further than the next `@`, so the whole text is scanned once.
 */
const SPACED = /(?<![\w.@-])@([A-Za-z0-9._-]+(?: +[^\s@]*[^\s@.,;!?])+)(?<=[\p{L}\p{N}_)\]-])@/gu;
/** The longest name a session or a person goes by (`plugin/core/peers.ts`). */
const NAME_MAX = 80;
/** A machine name as reporters make them when they have a hyphen: no full stop, so never the domain of an email address. */
const HYPHENATED = /^(?=.*\p{L})[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)+$/u;

/**
 * The address of a spaced name nobody here has (`@Tester 2@box`), read whole so it never reaches the agent called by its first word (#1761). Prose has `@` in it too
 * (`@Tester mail ed@example.com`), so it counts only where what follows the second `@` reads as a place in Podium: a machine the place knows (or one that starts with it),
 * nothing at all, or a hyphenated machine name. One of those in quotes or formatting is no machine typed, so it names no one (#1834).
 * Words that start with `group` or `everyone` are never such a name: those are addresses of their own, and what follows is the message.
 */
function unknownAt(text: string, at: number, from: number, name: string, machines: readonly RegExp[]): Whole | null {
  if (name.length > NAME_MAX || /^(?:group|everyone) /i.test(name)) return null;
  if (machines.some((m) => stickyAt(m, text, from))) return knownAt(text, at, from, name, machines);
  const read = addressAt(text, from, name);
  if (read) return text[read.end] !== '@' && HYPHENATED.test(read.m.location) ? { hits: [{ at, m: read.m }], end: read.end } : null;
  const inside = from + stickyAt(WRAPPING, text, from).length;
  NOTHING_TYPED.lastIndex = inside;
  const place = NOTHING_TYPED.test(text) || machines.some((m) => stickyAt(m, text, inside)) || HYPHENATED.test(addressAt(text, inside, name)?.m.location ?? '');
  return place ? { hits: [{ at, m: nowhere(name, '') }], end: from } : null;
}

/** The spaced names left after the known ones, each read by `unknownAt` and blanked out. `text` is what was typed, `rest` what the known names left of it. */
function unknownAddresses(text: string, rest: string, known: readonly string[]): { hits: Hit[]; rest: string } {
  const machines = new Set(['console']);
  for (const address of known) {
    const at = address.lastIndexOf('@');
    const machine = address.slice(at + 1).trim().toLowerCase();
    if (at > 0 && machine) machines.add(machine);
  }
  const patterns = machinePatterns([...machines]);
  const hits: Hit[] = [];
  const found: { at: number; end: number }[] = [];
  let done = 0;
  for (const hit of rest.matchAll(SPACED)) {
    // Words that run over a name already read are not one name.
    if (hit.index < done || !text.startsWith(hit[0], hit.index)) continue;
    const read = unknownAt(rest, hit.index, hit.index + hit[0].length, hit[1]!, patterns);
    if (!read) continue;
    hits.push(...read.hits);
    found.push({ at: hit.index, end: read.end });
    done = read.end;
  }
  return { hits, rest: blank(rest, found) };
}

/** The mention one word-by-word match in `text` is, and how much of the text it took, or null for an `@` with nothing after it. */
function wordMention(hit: RegExpExecArray, text: string): Whole | null {
  const at = hit.index;
  const name = trimEnd(hit[1] ?? '');
  if (!name) return null;
  const from = at + hit[0].length;
  const whole = (m: ParsedMention, end = from): Whole => ({ hits: [{ at, m }], end });
  if (hit[2] === undefined) {
    const word = name.toLowerCase();
    if (word === 'group') return whole({ kind: 'group', typed: 'group' });
    if (word === 'everyone') return whole({ kind: 'everyone', typed: 'everyone' });
    return whole({ kind: 'plain', name, typed: name });
  }
  const read = WORD_START.test(text[from] ?? '') ? addressAt(text, from, name) : null;
  const typedEnd = read ? typedEndOf(from, read.m) : from;
  if (text[typedEnd] === '@') return ranOn(text, at, from, typedEnd, name);
  if (read) return whole(read.m, read.end);
  // No machine typed, whatever follows (a quote, formatting, a bracket): an address all the same, which names no one, never text the message goes to everyone with
  // (#1761, #1834). Stops and another `@` are run into it.
  const stops = from + stickyAt(STOPS, text, from).length;
  if (text[stops] === '@') return ranOn(text, at, from, stops, name);
  return whole(nowhere(name, ''));
}

/** The mentions in `text`, each once, in the order typed. `known` is the `name@location` of each agent and person the place can address. */
export function parseMentions(text: string, known: readonly string[] = []): ParsedMention[] {
  const whole = wholeAddresses(text, known);
  const spaced = unknownAddresses(text, whole.rest, known);
  const hits = [...whole.hits, ...spaced.hits];
  const rest = spaced.rest;
  let done = 0;
  for (const hit of rest.matchAll(MENTION)) {
    // An `@` inside an address already read is part of it.
    if (hit.index < done) continue;
    const read = wordMention(hit, rest);
    if (!read) continue;
    hits.push(...read.hits);
    done = read.end;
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
