// What Admin > Archived channels shows of a permanent delete (#1496, mockup/podium-delete-archived-channel.html): a row's request as a badge with its status in words, and the row's Actions menu with each item on or off for this Admin.
// Names are text nodes. A request holds ids, names, counts and times, never a message.
import { IconCertCross, IconClock, IconOff } from "../components/Icons";
import type { ArchivedChannelRow, ChannelDeleteAdmin } from "./adminApi";
import type { MenuGroup } from "./RowMenu";
import { when } from "./when";

const DAY = 86_400_000;
/** The reason the admin secret is refused every step: each approval is a named person's own. */
export const NEEDS_NAMED_ADMIN = "Needs a named Admin. The admin secret cannot ask for or approve a delete.";

/** The Admin viewing the page: their person id (null for the admin secret) and how many named Admins there are (null until read). */
export interface Viewer {
  me: number | null;
  admins: number | null;
}

/** "Dana Whitlock (you), Priya Shah": the Admins listed, the signed-in one marked. */
const named = (list: ChannelDeleteAdmin[], me: number | null): string => list.map((a) => a.name + (a.id === me ? " (you)" : "")).join(", ");
const day = (t: number): string => new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** The request's state: a badge (shape, word and color) and its status in plain text. Nothing for a row that has none. */
export function RequestStatus({ row, me, now }: { row: ArchivedChannelRow; me: number | null; now: number }) {
  const r = row.request;
  if (!r) return null;
  const asked = `Asked by ${r.requestedByName}, ${when(r.requestedAt)}.`;
  if (r.state === "open") {
    const left = Math.max(1, Math.round((r.expiresAt - now) / DAY));
    return (
      <>
        <div>
          <span className="badge soon">
            <IconClock />
            Pending
          </span>
        </div>
        <span className="hint">
          {asked} {r.approved.length} of {r.approved.length + r.pending.length} approved: {named(r.approved, me)}.
          {r.pending.length > 0 && ` Not answered: ${named(r.pending, me)}.`} Expires in {left} {left === 1 ? "day" : "days"}, on {day(r.expiresAt)}.
        </span>
        <span className="hint">Unarchive is off until it is answered, expires or is refused.</span>
      </>
    );
  }
  if (r.state === "refused") {
    return (
      <>
        <div>
          <span className="badge bad">
            <IconCertCross />
            Refused
          </span>
        </div>
        <span className="hint">
          Refused by {r.endedByName}, {when(r.endedAt)}. {asked} Nothing was deleted.
        </span>
      </>
    );
  }
  return (
    <>
      <div>
        <span className="badge off">
          <IconOff />
          Expired
        </span>
      </div>
      <span className="hint">
        Lapsed {when(r.endedAt)}. {asked.slice(0, -1)}, with no answer in 7 days. Nothing was deleted.
      </span>
    </>
  );
}

/** Whether the approval this Admin would give is the last one needed. */
export const isLastApproval = (row: ArchivedChannelRow, me: number | null): boolean => row.request?.state === "open" && row.request.pending.length === 1 && row.request.pending[0]!.id === me;

/** The row's Actions menu. An item that does not apply is disabled, not hidden, and says why. */
export function menuOf(row: ArchivedChannelRow, v: Viewer): MenuGroup[] {
  const r = row.request;
  const open = r?.state === "open";
  const secret = v.me === null;
  const pending = open && r.pending.some((a) => a.id === v.me);
  const mine = open && r.requestedById === v.me;
  const answerOff = !open || !pending || secret;
  // An Admin made after the request was asked is in neither list: they were not asked, which is not the same as having answered.
  const answered = open && r.approved.some((a) => a.id === v.me);
  const answerWhy = !open ? "No request is open." : secret ? NEEDS_NAMED_ADMIN : answered ? "You already answered." : "You were not asked: you became an Admin after the request was made.";
  const askWhy = open ? "A request is already open." : secret ? NEEDS_NAMED_ADMIN : "Counting the Admins.";
  return [
    { heading: "Channel", items: [{ label: "Unarchive", act: "unarchive", disabled: open, why: "Off while a delete request is open." }] },
    {
      heading: "Permanent delete",
      items: [
        { label: v.admins === 1 ? "Delete permanently" : "Request permanent delete", act: "ask", danger: true, disabled: open || secret || v.admins === null, why: askWhy },
        { label: "Approve", act: "approve", disabled: answerOff, why: answerWhy },
        { label: "Refuse", act: "refuse", danger: true, disabled: answerOff, why: answerWhy },
        { label: "Cancel request", act: "cancel", disabled: !mine, why: open ? "Only the Admin who asked can cancel it." : "No request is open." },
      ],
    },
  ];
}
