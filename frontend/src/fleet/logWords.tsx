// The words of the logs that name a memory (#1680, SPEC 13.13, mockup/podium-align-my-memories.html section 34): one wording on every line of My log, a memory's Log and a project's log, with the memory's name as
// it was at the touch. A line never holds the memory's text. Every name is a text node.
import { plural, hashOf } from "./memoriesView";
import type { MemoryLogEntry } from "./respondApi";

/** A line's words around the memory it names: `pre`, the name, `post`. `named` is false for a line about no memory. */
export interface LogWords {
  pre: string;
  name: string | null;
  post: string;
}

/**
 * What a pin did to a memory (#1515), in the board's words for the memory log: the pin, the unpin, a release when the chat went, and an Admin's assignment to another person. One list, for a memory's Log
 * and for a project's record.
 */
const PIN_ACT_WORDS: Record<string, string> = {
  pin: "Pinned in chat",
  unpin: "Pin removed",
  "pin-release": "Pin released because the chat was removed",
  "pin-assign": "Pin assigned to another person",
};

/** `[pre, post]` of the acts that name a memory; the name goes between. */
const ACTS: Record<string, readonly [string, string?]> = {
  create: ["Created"],
  change: ["Changed"],
  open: ["Opened"],
  vote: ["Voted on"],
  flag: ["Flagged"],
  unflag: ["Cleared the flag on"],
  "flag-clear": ["Cleared the flag on"],
  "flags-clear": ["Cleared the flags on"],
  delete: ["Moved", " to Recently deleted"],
  purge: ["Purged"],
  link: ["Linked"],
  request: ["Asked for a change to"],
  approval: ["Approved a change to"],
  rejection: ["Rejected a change to"],
  "out-of-date": ["Noticed a request out of date for"],
  pin: [`${PIN_ACT_WORDS.pin}:`],
  unpin: [`${PIN_ACT_WORDS.unpin}:`],
  "pin-release": [`${PIN_ACT_WORDS["pin-release"]}:`],
  "pin-assign": [`${PIN_ACT_WORDS["pin-assign"]}:`],
  offer: ["Offered"],
  "offer-withdraw": ["Withdrew an offer of"],
  "offer-accept": ["Saved an offer as"],
  "offer-decline": ["Declined an offer of"],
  "offer-expire": ["An offer lapsed:"],
};

/** What the words of a line are made from: an entry of a log, or a line of a project's record. */
export type Touch = Pick<MemoryLogEntry, "act" | "memoryName" | "loadedCount" | "clearReason">;

/** A memory's name, or the words for one that has none left. */
const nameOr = (e: Touch, fallback: string): string => e.memoryName || fallback;

/**
 * What one entry says. `count` folds a day's repeated views into one line ("Opened x 12 times today"); `day` says which day. A cleared flag says the reason given, where the server sends it.
 */
export function logWords(e: Touch, fallback = "a memory", count = 1, day = ""): LogWords {
  if (e.act === "session-load" && e.loadedCount != null) return { pre: `Loaded a session with ${plural(e.loadedCount, "memory", "memories")}`, name: null, post: "" };
  if (e.act === "search") return { pre: "Searched", name: null, post: "" };
  if (e.act === "offer-block") return { pre: "Blocked a sender of offers", name: null, post: "" };
  if (e.act === "session-load") return { pre: "Loaded a session with memories", name: null, post: "" };
  const [verb, after = ""] = ACTS[e.act] ?? [e.act];
  const folded = e.act === "open" && count > 1 ? ` ${count} times${day === "" ? "" : ` ${day}`}` : "";
  const reason = e.clearReason ? `. Reason: ${e.clearReason}` : "";
  return { pre: `${verb} `, name: nameOr(e, fallback), post: `${after}${folded}${reason}` };
}

export const textOf = (w: LogWords): string => `${w.pre}${w.name ?? ""}${w.post}`;

/** A line's words with the memory's name a link where the reader can still open the memory, and plain text where not. */
export function Named({ words, id, open }: { words: LogWords; id: string | null; open: boolean }) {
  if (words.name === null || id === null || !open) return <>{textOf(words)}</>;
  return (
    <>
      {words.pre}
      <a className="mm-open" href={hashOf({ view: "memory", id })}>
        {words.name}
      </a>
      {words.post}
    </>
  );
}

/** The columns of the logs' table: When, What, Who, at the board's shares. */
export function LogCols() {
  return (
    <colgroup>
      <col className="mm-p20" />
      <col className="mm-p48" />
      <col className="mm-p32" />
    </colgroup>
  );
}

/** Who did it, in the board's words: "You, in the console", "Your agent main, on dev-laptop", "Sam Okafor", "Mara Quist's agent, on build-pi". */
export function logWho(e: MemoryLogEntry, me: number | null): string {
  const mine = e.personId !== null && e.personId === me;
  const agent = e.agentName !== null || (e.agentId ?? null) !== null;
  const on = e.machine ? `, on ${e.machine}` : "";
  if (mine) return agent ? `Your agent${e.agentName ? ` ${e.agentName}` : ""}${on}` : "You, in the console";
  if (e.personName) return agent ? `${e.personName}'s agent${on}` : e.personName;
  return agent ? (e.agentName ? `${e.agentName}, an agent` : "An agent") : "A person";
}
