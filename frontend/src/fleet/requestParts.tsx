// The parts the project requests share (#1404, SPEC 13.3 and 13.8, mockup/podium-align-project-requests.html): the text diff, the warning about an address or a home folder path, and the words of a request's kind, version
// and state. The text of a request is data: every line is a text node and never markup.
import type { ReactNode } from "react";
import { IconWarn } from "./components/Icons";
import type { RequestContent, RequestRow, RequestWarning } from "./respondApi";

export interface DiffLine {
  /** "+" added, "-" removed, " " unchanged. */
  sign: "+" | "-" | " ";
  text: string;
}

/** The most lines compared pair by pair: a longer pair is shown as all removed and all added, which is correct and cheap. */
const COMPARE_CAP = 4_000_000;

/** A line diff of two texts: the longest common run of lines is kept, the rest is removed and added. */
export function diffLines(before: readonly string[], after: readonly string[]): DiffLine[] {
  if (before.length * after.length > COMPARE_CAP) return [...before.map((text) => ({ sign: "-" as const, text })), ...after.map((text) => ({ sign: "+" as const, text }))];
  const n = before.length;
  const m = after.length;
  const len: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i]![j] = before[i] === after[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (before[i] === after[j]) out.push({ sign: " ", text: before[i++]! }), j++;
    else if (len[i + 1]![j]! >= len[i]![j + 1]!) out.push({ sign: "-", text: before[i++]! });
    else out.push({ sign: "+", text: after[j++]! });
  }
  while (i < n) out.push({ sign: "-", text: before[i++]! });
  while (j < m) out.push({ sign: "+", text: after[j++]! });
  return out;
}

/** The lines of a memory's text for a diff. A field other than the body shows only when it differs from the other side, so an update that changes one sentence is one changed line. */
function contentLines(c: RequestContent, other?: RequestContent): string[] {
  const head: string[] = [];
  if (other) {
    if (c.name !== other.name) head.push(`Title: ${c.name}`);
    if (c.description !== other.description) head.push(`Description: ${c.description}`);
    if (c.type !== other.type) head.push(`Type: ${c.type}`);
    if (c.tags.join(",") !== other.tags.join(",")) head.push(`Tags: ${c.tags.join(", ")}`);
  }
  return [...head, ...c.body.split("\n")];
}

/** What a request changes, as diff lines: an add is every line added, a remove every line struck, an update the lines that differ between the version it was made from and the proposal. A link has none. */
export function diffOf(r: Pick<RequestRow, "action">, proposed: RequestContent | null, base: RequestContent | null, current: RequestContent | null): DiffLine[] | null {
  if (r.action === "link") return null;
  if (r.action === "add") return proposed ? contentLines(proposed).map((text) => ({ sign: "+" as const, text })) : [];
  if (r.action === "remove") return (base ?? current) ? contentLines((base ?? current)!).map((text) => ({ sign: "-" as const, text })) : [];
  if (!proposed) return [];
  const from = base ?? current;
  return from ? diffLines(contentLines(from, proposed), contentLines(proposed, from)) : contentLines(proposed).map((text) => ({ sign: "+" as const, text }));
}

const SIGN_CLASS: Record<DiffLine["sign"], string | undefined> = { "+": "a", "-": "r", " ": undefined };
const SIGN_MARK: Record<DiffLine["sign"], string> = { "+": "+", "-": "−", " ": " " };

/** The text diff: a sign and a tint, so a change never rests on colour alone. A removed line is struck through. */
export function TextDiff({ lines, label }: { lines: DiffLine[]; label: string }) {
  return (
    <div className="mm-diff" role="group" aria-label={label} data-testid="request-diff">
      {lines.map((l, i) => (
        <div key={i} className={SIGN_CLASS[l.sign]}>
          <span aria-hidden="true">{SIGN_MARK[l.sign]}</span>
          <span>
            {l.sign === "+" && <span className="vh">Added: </span>}
            {l.sign === "-" && <span className="vh">Removed: </span>}
            {l.text}
          </span>
        </div>
      ))}
    </div>
  );
}

const KIND_WORDS: Record<RequestWarning["kind"], string> = { address: "Network address", path: "Home folder path" };
const KIND_NOUN: Record<RequestWarning["kind"], string> = { address: "an address", path: "a path" };

/** "an address", "a path" or "an address and a path", from what was found. */
const foundWords = (w: readonly RequestWarning[]): string => {
  const kinds = (["address", "path"] as const).filter((k) => w.some((x) => x.kind === k));
  return kinds.map((k) => KIND_NOUN[k]).join(" and ");
};

/**
 * The warning that a text holds a network address or a home folder path, in the warning colour, above the buttons of a form and again before an approval. It lists what it found and blocks nothing.
 * `reader` says who will read the text: "Everyone in garden-api can read a project memory, and so can their agents" when it is sent, "Every member and their agents will read it" when it is approved.
 */
export function Findings({ warnings, subject, reader }: { warnings: readonly RequestWarning[]; subject: string; reader: ReactNode }) {
  if (warnings.length === 0) return null;
  return (
    <div className="callout mm-ask" data-testid="request-warning">
      <IconWarn className="wicon" />
      <div>
        <p className="mm-nomargin">
          <b>
            {subject} holds {foundWords(warnings)}.
          </b>{" "}
          {reader} Nothing is blocked.
        </p>
        <ul className="mm-finds">
          {warnings.map((w, i) => (
            <li key={`${w.kind}|${w.line}|${i}`}>
              <span className="badge serious">
                <IconWarn />
                {KIND_WORDS[w.kind]}
              </span>
              <code>{w.value}</code>
              <span className="hint mm-nomargin">line {w.line}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export const KIND_LABEL: Record<RequestRow["action"], string> = { add: "Add", update: "Update", remove: "Remove", link: "Link" };

/** "Version 4" when the server says which, else where it stands in words. */
export function madeFrom(r: RequestRow): string {
  if (r.action === "add") return "New";
  if (r.baseVersionNumber) return `Version ${r.baseVersionNumber}`;
  return r.stale ? "An earlier version" : "The current version";
}

/** The short form for a table's cell: "Version 4" when the server says which, else Current or Older. */
export function madeFromCell(r: RequestRow): string {
  if (r.action === "add") return "New";
  if (r.baseVersionNumber) return `Version ${r.baseVersionNumber}`;
  return r.stale ? "Older" : "Current";
}

export const dayWords = (t: number): string => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The person who sent it, with the agent when one did. */
export const fromWords = (r: RequestRow): string => (r.requestedByAgentName ? `${r.requester.name}, by agent ${r.requestedByAgentName}` : r.requester.name);

/** The person who decided it, with the agent when one did. A decision by an agent the server did not name is still said to be one. */
export function decidedWords(r: RequestRow): string {
  if (r.decidedByName) return r.decidedByAgentName ? `${r.decidedByName}, by agent ${r.decidedByAgentName}` : r.decidedByName;
  return r.decidedBy?.startsWith("agent:") ? "An agent" : "A maintainer";
}

/** The title of a request, in the words of the board: "Request to add reference_x". */
export function titleOf(r: RequestRow): string {
  return `Request to ${r.action} ${r.name ?? "a memory"}`;
}

/** The count line under a reason box: how many characters, and how many more are needed. */
export function reasonCount(n: number, min: number, max: number): string {
  if (n >= min) return `${n} characters (${min} to ${max})`;
  return `${n} ${n === 1 ? "character" : "characters"}, ${min - n} more needed (${min} to ${max})`;
}

const joinNames = (names: readonly string[]): string => (names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** Who decides a project's requests, as the sentence says it: the maintainers by name, or that a project with none waits for an Admin to appoint one. Before the project's page is read, the plain word. */
export function decidePhrase(names: readonly string[], none: boolean | undefined): string {
  if (names.length === 1) return `${names[0]} decides`;
  if (names.length > 1) return `${joinNames(names)} decide`;
  return none ? "A maintainer, once an Admin appoints one, decides" : "The maintainers decide";
}

/** Who is told of a flag or an ask: the maintainers by name, and the Admins when there is none. */
export function toldPhrase(names: readonly string[], none: boolean | undefined): string {
  if (names.length === 1) return `${names[0]} is told`;
  if (names.length > 1) return `${joinNames(names)} are told`;
  return none ? "The Admins are told" : "The maintainers are told";
}
