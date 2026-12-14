// An Admin's read of a group channel, and what its members see (#1490, DECISIONS 88 rule 8, PROJECT.md "An Admin Never Reads in Silence", mockup/podium-group-channels.html): the warning with a way to
// cancel, the page an Admin who is not a member sees before reading, the banners while one reads, and the red notice a member sees naming the Admin. None of it holds a message's text.
import { useRef } from "react";
import { adminWho, groupChannelRecordLine, onDay, readersStops, type AdminRead, type AdminReading, type GroupChannelOther, type GroupChannelReadNote } from "../chatData";
import { ChEye, ChLock, ChWarn } from "./ChatIcons";
import { Modal } from "./Modal";

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a member sees above the messages while an Admin reads: a red notice naming each Admin, which clears about 30 seconds after the last one stops. */
export function MemberReadBanner({ readers }: { readers: AdminReading[] }) {
  if (!readers.length) return null;
  const names = readers.map((r) => adminWho(r.admin));
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return (
    <div className="ch-nav ro crit" role="status" data-testid="chat-group-reading-banner">
      <ChEye />
      <span>
        <b>
          {who} {names.length === 1 ? "is" : "are"} reading this channel.
        </b>{" "}
        Everyone in it is told while an Admin reads. The notice clears about 30 seconds after {readersStops(readers)}.
      </span>
    </div>
  );
}

/** What an Admin who is reading sees: that they cannot send, who was told and that it is logged; with the cases of no member and no other Admin. */
export function AdminReadBanners({ name, note, onStop }: { name: string; note: GroupChannelReadNote | null; onStop: () => void }) {
  const told = !note ? "Its members are told while you read." : note.unreachable ? "No one is in it to be told." : note.empty ? "No one is in it to be told." : `All ${plural(note.told, "member is", "members are")} told, in the console and in the reporter, while you read.`;
  return (
    <>
      <div className="ch-nav ro crit" role="status" data-testid="chat-group-admin-reading">
        <ChLock />
        <span>
          <b>You are reading {name} as an Admin. You cannot send here.</b> {told} Podium logs that you read it, never the text.
        </span>
        <button type="button" className="btn sm" data-testid="chat-group-stop-reading" onClick={onStop}>
          Stop reading
        </button>
      </div>
      {note?.sole && (
        <div className="ch-nav ro gc-warn" role="status" data-testid="chat-group-sole-admin">
          <ChWarn />
          <span>
            <b>You are the only Admin, so no other Admin was told.</b> Podium recorded that you read it, and logged that no other Admin could be told.
          </span>
        </div>
      )}
      {note?.empty && !note.sole && (
        <div className="ch-nav ro gc-warn" role="status" data-testid="chat-group-empty-told">
          <ChWarn />
          <span>
            <b>No one is in this channel, so the other Admins were told.</b> They can see that you are reading it.
          </span>
        </div>
      )}
    </>
  );
}

/**
 * The warning, with a way to cancel: it says who is told and what is logged, and reads nothing until the Admin says so. `search` is the Admin's search of group channels in place of one read; with a
 * `name` (the channels picked, `channels` of them) it names them and how many members are told (#1036, mockup/podium-align-chat.html section 8).
 */
export function ReadWarning(p: { name: string; members: number; as: string; search?: boolean; channels?: number; onCancel: () => void; onRead: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const empty = p.members === 0;
  if (p.search && p.name) return <SearchWarning {...p} cancel={cancel} />;
  const title = p.search ? "Search group channels as an Admin?" : `Read ${p.name} as an Admin?`;
  const tells = p.search ? (
    <>Searching tells every member of the channels it searches, in the console and in <code>podium-reporter</code>, when it runs.</>
  ) : empty ? (
    <>No one is in it now, so the other Admins are told that you read it.</>
  ) : (
    <>Reading it tells all {plural(p.members, "member", "members")}, in the console and in <code>podium-reporter</code>, for as long as you read.</>
  );
  return (
    <Modal titleId="gcr-h" title={title} className="ed-confirm gc-warn-modal" role="alertdialog" describedBy="gcr-b" initialFocus={cancel} onClose={p.onCancel}>
      <div className="mb" id="gcr-b" data-testid="chat-group-warning">
        <p>
          {p.search ? "Group channels are private." : `${p.name} is a private channel.`} {tells} Podium logs who read it, whose it is and when, never the text.
        </p>
        <div className="gc-see">
          <h3>What they see</h3>
          <div className="ch-nav ro crit">
            <ChEye />
            <span>
              <b>
                {adminWho(p.as)} is {p.search ? "searching the group channels" : "reading this channel"}.
              </b>{" "}
              {p.search ? "Everyone in a channel searched is told." : empty ? "The other Admins are told." : "Everyone in it is told while an Admin reads."}
            </span>
          </div>
        </div>
        <p className="hint">You read as {p.as}. The admin secret cannot read a group channel. A person who left the group is not told.</p>
        <div className="acts">
          <button type="button" className="btn" ref={cancel} onClick={p.onCancel}>
            Cancel
          </button>
          <button type="button" className="btn pri" data-testid="chat-group-confirm-read" onClick={p.onRead}>
            {empty && !p.search ? "Read and tell the other Admins" : p.search ? "Search and tell the members" : `Read and tell ${plural(p.members, "member", "members")}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/**
 * The warning of an Admin's search of the group channels they picked: which, how many members are told, what the members see and what is logged. Cancel searches nothing and tells no one. With more
 * than one channel no number is given: `members` is a sum of counts with no ids, and one person may be in several of them.
 */
function SearchWarning(p: { name: string; members: number; as: string; channels?: number; cancel: { current: HTMLButtonElement | null }; onCancel: () => void; onRead: () => void }) {
  const many = (p.channels ?? 1) > 1;
  const empty = p.members === 0;
  return (
    <Modal titleId="gcr-h" title={`Search ${p.name} as an Admin?`} className="ed-confirm gc-warn-modal" role="alertdialog" describedBy="gcr-b" initialFocus={p.cancel} onClose={p.onCancel}>
      <div className="mb" id="gcr-b" data-testid="chat-group-warning">
        <p>
          <bdi>{p.name}</bdi> {many ? "are private group channels" : "is a private group channel"}. You are not a member. A search shows you what {many ? "their" : "its"} members wrote, so{" "}
          {empty ? "the other Admins are told" : many ? "all their members are told" : `all ${plural(p.members, "member is", "members are")} told`}, in the console and in <code>podium-reporter</code>, for as long as you search. Podium logs who
          searched, whose channel and when, never the text.
        </p>
        <div className="gc-see">
          <h3>What they see</h3>
          <div className="ch-nav ro crit">
            <ChEye />
            <span>
              <b>{adminWho(p.as)} is reading this channel.</b> Everyone in it is told while an Admin reads.
            </span>
          </div>
        </div>
        <p className="hint">You search as {p.as}. The admin secret cannot search a group channel. An archived channel is not searched.</p>
        <div className="acts">
          <button type="button" className="btn" ref={p.cancel} onClick={p.onCancel}>
            Cancel
          </button>
          <button type="button" className="btn pri" data-testid="chat-group-confirm-read" onClick={p.onRead}>
            {empty ? "Search and tell the other Admins" : many ? "Search and tell the members" : `Search and tell ${plural(p.members, "member", "members")}`}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** The page of a channel an Admin is not in, before any read: it says so and offers the read after a warning. The admin secret is told that reading needs a named Admin and is offered nothing. */
export function BeforeRead({ other, secret, readers, records, onOpen, onBack }: { other: GroupChannelOther; secret: boolean; readers: AdminReading[]; records: AdminRead[]; onOpen: () => void; onBack: () => void }) {
  return (
    <section className="ch-thread" aria-labelledby="th-h" data-testid="chat-group-before-read">
      <button type="button" className="btn sm ch-back" onClick={onBack}>
        Back to the list
      </button>
      <div className="ch-head">
        <h2 id="th-h" tabIndex={-1}>
          <span className="nm">
            <bdi>{other.name}</bdi>
          </span>
          <span className="gc-hlock" title="Private">
            <ChLock />
          </span>
        </h2>
        <div className="sub">
          <span>{plural(other.members, "member", "members")}</span>
          <span className="tag">
            <ChLock /> Private
          </span>
        </div>
      </div>
      <div className="ch-alert">
        <MemberReadBanner readers={readers} />
      </div>
      <div className="ch-blank">
        {secret ? (
          <>
            <b>The admin secret cannot read a group channel.</b>
            <p>It names no one, so no member could be told who is reading. Sign in with your name and token, as an Admin, to read {other.name}. Every member is told when you do.</p>
            <p className="hint">The admin secret is for setting Podium up, and still opens Admin.</p>
          </>
        ) : (
          <>
            <b>{other.name} is a private channel.</b>
            <p>You are not a member. You can read it as an Admin, after a warning, and {other.members === 0 ? "the other Admins are told" : "every member is told"}.</p>
            <div className="gc-actrow">
              <button type="button" className="btn" aria-haspopup="dialog" data-testid="chat-group-read-as-admin" onClick={onOpen}>
                Read as an Admin…
              </button>
            </div>
          </>
        )}
        {records.length > 0 && (
          <ul className="ch-msgs" data-testid="chat-group-records">
            {records.map((r) => (
              <li key={`${r.admin}:${r.startedAt}:${r.kind ?? "read"}`} className="ch-rec" title={onDay(r.startedAt)}>
                <span aria-hidden="true">
                  <ChEye />
                </span>
                <span>{groupChannelRecordLine(r)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
