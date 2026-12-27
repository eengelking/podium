import { Fragment, type ReactNode } from "react";

// The console's one Markdown renderer: an agent's task prompt and final answer (issue #97), plans, report
// documents, offers, and a memory's text and resources (#1840). It builds React elements and never an HTML
// string, so raw HTML in the text is shown as text and nothing is injected (SPEC 7.7). Supported: headings,
// ordered and unordered lists with one level of nesting, tables, block quotes, fenced code, paragraphs, and
// inline code, bold, italic and links. An image stays as its text, so no address is ever fetched; anything
// else shows as plain text.

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

// code span | bold | italic (* or _), and `[[ref]]` for a caller that draws it. Each run cannot cross its own
// closing marker, so a match never backtracks far (#362). A `*` that closes italic follows a non-space, so
// two globs on a line (`*.ts and *.md`, `src/**/*.ts`) stay as written. Links are found by findLink below.
const MARKS = /`([^`\n]+)`|(?<!\/)\*\*(?![*/])((?:[^*\n]|\*(?!\*))+)\*\*(?!\/)|__([^_\n]+)__|(?<!\/)\*([^\s*/](?:[^*\n]*[^\s*/])?)\*|(?<![A-Za-z0-9])_([^\s_][^_\n]*)_(?![A-Za-z0-9])/;
const INLINE = new RegExp(MARKS.source, "g");
const INLINE_WIKI = new RegExp(`${MARKS.source}|\\[\\[([^[\\]\\n]+)\\]\\]`, "g");

/** What a caller may change in how the text is drawn. */
interface Draw {
  /** Draws a `[[ref]]`. Without it the brackets are plain text. */
  wiki?: (ref: string) => ReactNode;
  /** Draws a run of plain text, such as to mark a search's words. */
  text?: (s: string) => ReactNode;
}

type Link = { at: number; len: number; text: string; url: string };

// Finds links, `[text](url)`, in one left-to-right pass. The text runs to the first `]` and may not hold a
// newline; the URL is a run of non-space, non-parenthesis characters and balanced `(...)` groups (one level,
// #274). A regex for this backtracked quadratically on a long run of `[`, since every `[` rescans to the same
// `]`, so this scans by hand: one `]` is tried once, and the URL run end is worked out once per string (#362).
function linkFinder(src: string): (from: number) => Link | null {
  if (!src.includes("](")) return () => null;
  const n = src.length;
  let close = -1; // the nearest `]` found so far
  let newline = -1; // the nearest `\n` found so far
  let runEnd: Int32Array | null = null;

  // runEnd[i] is where the URL run that starts at i ends: it stops at a space, a `)`, or a `(` with no group.
  const urlRuns = (): Int32Array => {
    const end = new Int32Array(n + 1);
    const stop = new Int32Array(n + 1); // the nearest space or parenthesis at or after i
    end[n] = n;
    stop[n] = n;
    for (let i = n - 1; i >= 0; i--) {
      const ch = src[i]!;
      const isStop = ch === "(" || ch === ")" || /\s/.test(ch);
      stop[i] = isStop ? i : stop[i + 1]!;
      if (ch === "(") {
        const g = stop[i + 1]!;
        end[i] = g < n && src[g] === ")" ? end[g + 1]! : i;
      } else {
        end[i] = isStop ? i : end[i + 1]!;
      }
    }
    return end;
  };

  return (from) => {
    let i = src.indexOf("[", from);
    while (i !== -1) {
      if (close <= i) close = src.indexOf("]", i + 1);
      if (close === -1) return null;
      if (newline <= i) {
        const nl = src.indexOf("\n", i + 1);
        newline = nl === -1 ? Infinity : nl;
      }
      if (close > i + 1 && newline > close && src[close + 1] === "(") {
        runEnd ??= urlRuns();
        const start = close + 2;
        const end = runEnd[start]!;
        if (end > start && src[end] === ")") {
          return { at: i, len: end + 1 - i, text: src.slice(i + 1, close), url: src.slice(start, end) };
        }
        // Every `[` before this `]` fails the same way; go on from it.
        i = src.indexOf("[", close);
      } else {
        i = src.indexOf("[", i + 1);
      }
    }
    return null;
  };
}

function inline(src: string, keyBase: string, draw: Draw): ReactNode[] {
  const out: ReactNode[] = [];
  const re = new RegExp(draw.wiki ? INLINE_WIKI : INLINE);
  const findLink = linkFinder(src);
  const nextMark = (from: number) => {
    re.lastIndex = from;
    return re.exec(src);
  };
  let last = 0;
  let n = 0;
  const plain = (s: string) => out.push(draw.text ? <Fragment key={`${keyBase}-t${n++}`}>{draw.text(s)}</Fragment> : s);
  // The next mark and the next link, each kept until a match before it has consumed past its start.
  let mark = nextMark(0);
  let link = findLink(0);
  for (;;) {
    if (mark && mark.index < last) mark = nextMark(last);
    if (link && link.at < last) link = findLink(last);
    if (!mark && !link) break;
    const key = `${keyBase}-${n++}`;
    if (mark && (!link || mark.index < link.at)) {
      const m = mark;
      if (m.index > last) plain(src.slice(last, m.index));
      if (m[1] !== undefined) out.push(<code key={key}>{draw.text ? draw.text(m[1]) : m[1]}</code>);
      else if (m[2] !== undefined || m[3] !== undefined) out.push(<strong key={key}>{inline((m[2] ?? m[3])!, key, draw)}</strong>);
      else if (m[4] !== undefined || m[5] !== undefined) out.push(<em key={key}>{inline((m[4] ?? m[5])!, key, draw)}</em>);
      else out.push(<Fragment key={key}>{draw.wiki!(m[6]!)}</Fragment>);
      last = m.index + m[0].length;
    } else if (link) {
      const image = src[link.at - 1] === "!";
      if (link.at > last) plain(src.slice(last, link.at));
      if (image) plain(src.slice(link.at, link.at + link.len));
      else if (SAFE_HREF.test(link.url)) {
        out.push(
          <a key={key} href={link.url} target="_blank" rel="noopener noreferrer">
            {inline(link.text, key, draw)}
          </a>,
        );
      } else {
        plain(link.text);
      }
      last = link.at + link.len;
    }
  }
  if (last < src.length) plain(src.slice(last));
  return out;
}

// What follows a heading or list marker on a line: at least one space, then the text. Undefined when the
// marker is not followed by whitespace, or when the text holds U+2028 or U+2029 (the old line regexes used
// `.`, which stops at those, so such a line was never a heading or an item).
function afterMarker(line: string, from: number): string | undefined {
  const tail = line.slice(from);
  const rest = tail.trimStart();
  if (rest.length === tail.length) return undefined;
  if (rest.includes("\u2028") || rest.includes("\u2029")) return undefined;
  return rest;
}

// `#` to `######`, a space, then the text.
function headingOf(line: string): { level: number; text: string } | undefined {
  let level = 0;
  while (level < 7 && line[level] === "#") level++;
  if (level > 6) return undefined;
  if (level === 0) return undefined;
  const text = afterMarker(line, level);
  return text === undefined ? undefined : { level, text: text.trim() };
}

// Digits, `.` or `)`, a space, then the text; may be indented.
function orderedItemOf(line: string): string | undefined {
  const s = line.trimStart();
  let i = 0;
  while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
  if (i === 0 || (s[i] !== "." && s[i] !== ")")) return undefined;
  return afterMarker(s, i + 1);
}

// `-`, `*` or `+`, a space, then the text; may be indented.
function bulletItemOf(line: string): string | undefined {
  const s = line.trimStart();
  return s[0] === "-" || s[0] === "*" || s[0] === "+" ? afterMarker(s, 1) : undefined;
}

// The cells of a table row: split at each `|` that has no `\` before it, without the row's outer pipes.
function cellsOf(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.replaceAll("\\|", "|").trim());
}

// A table starts at a line with a `|` that a delimiter line (`|---|:--:|`) of as many cells follows.
function tableHeadOf(line: string, next: string | undefined): string[] | undefined {
  if (next === undefined || !line.includes("|") || !next.includes("|")) return undefined;
  const marks = cellsOf(next);
  if (!marks.every((c) => /^:?-+:?$/.test(c))) return undefined;
  const head = cellsOf(line);
  return head.length === marks.length ? head : undefined;
}

// A cell says its column's name where the app is narrow and a row is drawn as a card (#1840), cut so that a
// long header cannot be repeated at length on every row.
const COLUMN_NAME = 80;

function table(head: string[], rows: string[][], key: number, draw: Draw): ReactNode {
  return (
    <table key={key} className="md-table">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={i}>{inline(h, `th${key}-${i}`, draw)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>
            {/* A row with more cells than the header keeps them all, in the last column: nothing of the text is hidden. */}
            {(row.length > head.length ? [...row.slice(0, head.length - 1), row.slice(head.length - 1).join(" | ")] : row).map((c, i) => (
              <td key={i} data-l={labelOf(head[i]!)}>
                {inline(c, `td${key}-${r}-${i}`, draw)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// A line that starts another block ends a table, a `|` in it or not.
const startsBlock = (line: string): boolean => headingOf(line) !== undefined || orderedItemOf(line) !== undefined || bulletItemOf(line) !== undefined || /^\s*(>|`{3})/.test(line);

// A header's words for a card's label: a link is its text, and marks are dropped. Cut first, so the match stays short.
const labelOf = (head: string): string =>
  head
    .slice(0, 500)
    .replace(/\[([^[\]]*)\]\([^()\s]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .slice(0, COLUMN_NAME);

interface Props extends Draw {
  source: string;
  /** A single line break inside a paragraph or a quote stays a line break (a memory's text, #1840). */
  breaks?: boolean;
  /** The element level a `#` heading takes, deeper ones following to h5: for text drawn under a page's own headings. */
  headingFrom?: number;
}

export function Markdown({ source, breaks, headingFrom, wiki, text }: Props) {
  const draw: Draw = { wiki, text };
  const blocks: ReactNode[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; items: { text: string; sub: boolean }[] } | null = null;
  let quote: string[] = [];
  let fence: string[] | null = null;
  let fenceLen = 0;
  let k = 0;

  const run = (lines: string[], key: string): ReactNode =>
    breaks
      ? lines.map((l, i) => (
          <Fragment key={i}>
            {i > 0 && <br />}
            {inline(l, `${key}-${i}`, draw)}
          </Fragment>
        ))
      : inline(lines.join(" "), key, draw);
  const flushPara = () => {
    if (para.length) blocks.push(<p key={k++}>{run(para, `p${k}`)}</p>);
    para = [];
  };
  const flushList = () => {
    if (list) {
      const id = k++;
      const items = list.items.map((it, i) => (
        <li key={i} className={it.sub ? "md-sub" : undefined}>
          {inline(it.text, `l${id}-${i}`, draw)}
        </li>
      ));
      blocks.push(list.ordered ? <ol key={id}>{items}</ol> : <ul key={id}>{items}</ul>);
    }
    list = null;
  };
  const flushQuote = () => {
    if (quote.length) blocks.push(<blockquote key={k++}>{run(quote, `q${k}`)}</blockquote>);
    quote = [];
  };
  const flushFence = () => {
    if (fence) {
      const code = fence.join("\n");
      blocks.push(
        <pre key={k++}>
          <code>{text ? text(code) : code}</code>
        </pre>,
      );
    }
    fence = null;
  };
  const flushText = () => {
    flushPara();
    flushList();
    flushQuote();
  };
  // An item of the other kind starts a new list, unless it is indented: that one is the second level.
  const addItem = (ordered: boolean, item: string, line: string) => {
    flushPara();
    flushQuote();
    const sub = list !== null && line.length - line.trimStart().length >= 2;
    if (!list || (!sub && list.ordered !== ordered)) {
      flushList();
      list = { ordered, items: [] };
    }
    list.items.push({ text: item, sub });
  };

  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let at = 0; // the next line to read: a table takes several at once
  while (at < lines.length) {
    const line = lines[at++]!;
    if (fence !== null) {
      // A fence closes only on backticks alone on the line, at least as many as opened it (#274).
      const close = /^\s*(`{3,})\s*$/.exec(line);
      if (close && close[1]!.length >= fenceLen) flushFence();
      else fence.push(line);
      continue;
    }
    const open = /^\s*(`{3,})/.exec(line);
    if (open) {
      flushText();
      fence = [];
      fenceLen = open[1]!.length;
      continue;
    }
    let m: RegExpExecArray | null;
    let item: string | undefined;
    const heading = headingOf(line);
    const head = heading ? undefined : tableHeadOf(line, lines[at]);
    if (heading) {
      flushText();
      const level = headingFrom ? Math.min(headingFrom + heading.level - 1, 5) : heading.level;
      const Tag = `h${level}` as "h1";
      blocks.push(<Tag key={k++}>{inline(heading.text, `h${k}`, draw)}</Tag>);
    } else if (head) {
      flushText();
      const rows: string[][] = [];
      at++; // past the delimiter line
      while (at < lines.length && lines[at]!.includes("|") && !startsBlock(lines[at]!)) rows.push(cellsOf(lines[at++]!));
      blocks.push(table(head, rows, k++, draw));
    } else if ((item = orderedItemOf(line)) !== undefined) {
      addItem(true, item, line);
    } else if ((item = bulletItemOf(line)) !== undefined) {
      addItem(false, item, line);
    } else if ((m = /^\s*>\s?(.*)$/.exec(line))) {
      flushPara();
      flushList();
      quote.push(m[1]!);
    } else if (!line.trim()) {
      flushText();
    } else {
      flushList();
      flushQuote();
      para.push(line.trim());
    }
  }
  flushFence();
  flushText();
  return <>{blocks}</>;
}
