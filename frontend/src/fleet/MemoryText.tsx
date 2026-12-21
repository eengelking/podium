// The text of a memory as the board draws it (#1675, mockup/podium-align-my-memories.html md() and inline()): paragraphs, headings, lists with one level of nesting, bold, code, and [[links]] as buttons. Every piece is a
// text node or an element built here: the text of a memory is data and never becomes markup. A search's words are marked wherever they are in the text.
import { Fragment, type ReactNode } from "react";
import { hashOf } from "./memoriesView";

/** The memory a [[link]] names: by its ID (`[[id:...]]`, the form a save stores) or by its title, with no prefix and `_` as `-`, as the board matches them. */
export interface LinkTargets {
  /** ID to title. */
  byId: ReadonlyMap<string, string>;
  /** A title, as `titleKey` writes it, to its ID. */
  byTitle: ReadonlyMap<string, string>;
}

/** A title without its type prefix and with `-` for `_`, lower case: the key two spellings of one title share. */
export const titleKey = (s: string): string =>
  s
    .toLowerCase()
    .replace(/^(feedback|project|reference|user)[-_]/, "")
    .replace(/_/g, "-");

export function targetsOf(items: readonly { id: string; name: string }[]): LinkTargets {
  return { byId: new Map(items.map((x) => [x.id, x.name])), byTitle: new Map(items.map((x) => [titleKey(x.name), x.id])) };
}

/** The text with each `[[id:...]]` written as `[[title]]`, as the editor shows it. A link to a memory that is not known stays as it is. */
export const toNames = (text: string, t: LinkTargets): string => text.replace(/\[\[id:([0-9a-f-]+)\]\]/g, (all, id: string) => (t.byId.has(id) ? `[[${t.byId.get(id)}]]` : all));
/** The text with each `[[title]]` of a known memory written as `[[id:...]]`, so a rename never breaks the link. */
export const toIds = (text: string, t: LinkTargets): string =>
  text.replace(/\[\[([^[\]]+)\]\]/g, (all, ref: string) => {
    if (ref.startsWith("id:")) return all;
    const id = t.byTitle.get(titleKey(ref));
    return id ? `[[id:${id}]]` : all;
  });

const reEsc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The text with each word of a search marked, matched on the raw text so nothing is split inside an entity. */
export function Marked({ text, words }: { text: string; words: readonly string[] }): ReactNode {
  if (words.length === 0 || text === "") return text;
  const parts = text.split(new RegExp(`(${words.map(reEsc).join("|")})`, "gi"));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="mm-hit">
        {part}
      </mark>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

const open = (id: string): void => {
  window.location.hash = hashOf({ view: "memory", id });
};

function Inline({ text, targets, words }: { text: string; targets: LinkTargets; words: readonly string[] }) {
  return (
    <>
      {text.split(/(`[^`]*`)/).map((part, i) => {
        if (part.length > 1 && part.startsWith("`") && part.endsWith("`"))
          return (
            <code key={i}>
              <Marked text={part.slice(1, -1)} words={words} />
            </code>
          );
        return (
          <Fragment key={i}>
            {part.split(/(\*\*(?:[^*]|\*(?!\*))+\*\*|\[\[[^[\]]+\]\])/).map((piece, j) => {
              if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4)
                return (
                  <b key={j}>
                    <Marked text={piece.slice(2, -2)} words={words} />
                  </b>
                );
              if (piece.startsWith("[[") && piece.endsWith("]]")) {
                const ref = piece.slice(2, -2);
                const id = ref.startsWith("id:") ? ref.slice(3) : targets.byTitle.get(titleKey(ref));
                const name = id === undefined ? undefined : targets.byId.get(id);
                if (id !== undefined && name !== undefined)
                  return (
                    <button key={j} type="button" className="mm-open mm-link" onClick={() => open(id)}>
                      <Marked text={name} words={words} />
                    </button>
                  );
                return <Marked key={j} text={ref.startsWith("id:") ? "a memory that was deleted" : ref} words={words} />;
              }
              return <Marked key={j} text={piece} words={words} />;
            })}
          </Fragment>
        );
      })}
    </>
  );
}

type ListBlock = { kind: "list"; tag: "ul" | "ol"; items: { text: string; sub: boolean }[] };
type Block = { kind: "p"; text: string } | { kind: "h"; text: string } | ListBlock;

/** The blocks of a text: a line is a paragraph, a `#` line a heading, and a run of `-`, `*` or `1.` lines a list whose lines indented by two or more spaces are its second level. */
export function blocksOf(text: string): Block[] {
  const out: Block[] = [];
  let list: ListBlock | null = null;
  for (const line of text.split("\n")) {
    const li = /^(\s*)(?:([-*])|\d+\.)\s(.*)$/.exec(line);
    if (li) {
      const tag = li[2] ? "ul" : "ol";
      const sub = (li[1] ?? "").length >= 2;
      if (list === null || (!sub && list.tag !== tag)) {
        list = { kind: "list", tag, items: [] };
        out.push(list);
      }
      list.items.push({ text: (li[3] ?? "").trimStart(), sub });
      continue;
    }
    list = null;
    const hashes = /^#+/.exec(line);
    if (hashes) out.push({ kind: "h", text: line.slice(hashes[0].length).trimStart() });
    else if (line.trim()) out.push({ kind: "p", text: line });
  }
  return out;
}

/** A memory's text, drawn from its blocks. `targets` makes a [[link]] a button; `words` marks a search's words. */
export function Md({ text, targets, words = [] }: { text: string; targets: LinkTargets; words?: readonly string[] }) {
  return (
    <>
      {blocksOf(text).map((b, i) => {
        if (b.kind === "p") return <p key={i}><Inline text={b.text} targets={targets} words={words} /></p>;
        if (b.kind === "h") return <p key={i} className="mm-h"><Inline text={b.text} targets={targets} words={words} /></p>;
        const Tag = b.tag;
        return (
          <Tag key={i}>
            {b.items.map((it, j) => (
              <li key={j} className={it.sub ? "mm-sub" : undefined}>
                <Inline text={it.text} targets={targets} words={words} />
              </li>
            ))}
          </Tag>
        );
      })}
    </>
  );
}

/** The plain words of a text, for a search to match: a link is its title, bold and code lose their marks. */
export const plainOf = (text: string, t: LinkTargets): string =>
  text
    .replace(/\[\[id:([0-9a-f-]+)\]\]/g, (_, id: string) => t.byId.get(id) ?? "a memory that was deleted")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1");
