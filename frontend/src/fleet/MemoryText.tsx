// The text of a memory as the board draws it (#1675, #1840, mockup/podium-align-my-memories.html section 36): the console's Markdown, with [[links]] as buttons and a search's words marked wherever they are in
// the text. Every piece is a text node or an element: the text of a memory is data and never becomes markup.
import { Fragment, type ReactNode } from "react";
import { Markdown } from "./components/Markdown";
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

/** A memory's text, drawn as Markdown (#1840). `targets` makes a [[link]] a button, or plain words with `plain` (where there is no page to open, #1850); `words` marks a search's words. */
export function Md({ text, targets, words = [], plain = false }: { text: string; targets: LinkTargets; words?: readonly string[]; plain?: boolean }) {
  const marked = (s: string): ReactNode => <Marked text={s} words={words} />;
  const wiki = (ref: string): ReactNode => {
    const id = ref.startsWith("id:") ? ref.slice(3) : targets.byTitle.get(titleKey(ref));
    const name = id === undefined ? undefined : targets.byId.get(id);
    if (id === undefined || name === undefined) return marked(ref.startsWith("id:") ? "a memory that was deleted" : ref);
    if (plain) return marked(name);
    return (
      <button type="button" className="mm-open mm-link" onClick={() => open(id)}>
        {marked(name)}
      </button>
    );
  };
  return <Markdown source={text} breaks headingFrom={3} wiki={wiki} text={marked} />;
}

/** The plain words of a text, for a search to match: a link is its title, bold and code lose their marks. */
export const plainOf = (text: string, t: LinkTargets): string =>
  text
    .replace(/\[\[id:([0-9a-f-]+)\]\]/g, (_, id: string) => t.byId.get(id) ?? "a memory that was deleted")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`([^`]*)`/g, "$1");
