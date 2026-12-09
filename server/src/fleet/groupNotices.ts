// The notices of a group channel's membership lines (#1488, DECISIONS 88 rule 9). The store decides who is told of each change, in the same step as the change, and keeps each person's acknowledgement by id.
// This holds what a person is owed, the words, and the callouts of their reporter sessions, which go to the person only and never to the model. Nothing here holds a message: a notice names a person,
// a group and who did it. An acknowledgement is logged without any text.
import type { AdminNotice } from './chatAdminNotices.js';
import { adminWho } from './credentialReplacements.js';
import { codeOf } from './requestReads.js';
import type { GroupNotice } from '../storage/rows.js';
import type { Storage } from '../storage/types.js';

/** The lines a session is shown at most; the rest is counted. */
const LINES = 3;
/** The most people the cache holds; a new one past it drops the oldest. */
const MAX_TRACKED = 1000;
/** How long one look at what a person is owed is reused, so a report every few seconds does not read it every time. */
const CACHE_MS = 15_000;
/** A name is cut here in a line, so the longest line fits a reporter's 300 characters. */
const NAME_CUT = 40;
/** The name the server gives a change it made itself: not an Admin. */
const SERVER_NAME = 'Podium';

export const cut = (name: string): string => (name.length > NAME_CUT ? `${name.slice(0, NAME_CUT - 1)}…` : name);

/** A notice a person is owed, with what the console needs to word it: whether an Admin made the change, and whether closing it is all the person can do (the person removed: no acknowledgement is counted). */
export type OwedGroupNotice = GroupNotice & { byAdmin: boolean; closeOnly: boolean };

/** An Admin made the change: the admin secret (by name 'Admin') or a named Admin (who has an id). A change the server made ('Podium', no id) is not. */
export const byAdminOf = (n: Pick<GroupNotice, 'byId' | 'byName'>): boolean => n.byId !== null || (n.byName !== SERVER_NAME && n.byName.trim().toLowerCase() === 'admin');

/** "Dec 12": the day a request lapses, in UTC like the rest of the server's dates in words. */
const lapseDay = (t: number): string => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The reporter's callout of a permanent delete (#1496): who did it, what is asked of the Admin, counts only. The group is named here and in the Admin-only notices, nowhere else. */
function deleteCallout(n: GroupNotice, group: string, who: string): string {
  const d = n.detail;
  if (n.action === 'delete_requested') return `${who} asked to delete ${group} permanently. Your answer is needed: ${d?.approved ?? 1} of ${d?.of ?? 1} Admins has approved. It lapses on ${lapseDay(d?.expiresAt ?? n.t)}. Open Admin > Archived channels to approve or refuse.`;
  if (n.action === 'delete_approved') return `${who} approved deleting ${group}. ${d?.approved ?? 0} of ${d?.of ?? 0} Admins have approved.`;
  if (n.action === 'delete_refused') return `${who} refused to delete ${group}. The request ended and nothing was deleted.`;
  if (n.action === 'delete_expired') return `The request to delete ${group} lapsed after 7 days. Nothing was deleted.`;
  return `${group} was permanently deleted. ${d && d.of > 1 ? `All ${d.of} Admins approved.` : 'The only Admin approved.'} Its id and spend history stay.`;
}

export class GroupNotices {
  private readonly owed = new Map<number, { at: number; rows: OwedGroupNotice[] }>();

  /** `changed` is called when what a console shows may have moved, so open consoles read again. */
  constructor(
    private readonly storage: Pick<Storage, 'people'>,
    private readonly now: () => number,
    private readonly onChanged: () => void = () => {},
    private readonly cap = MAX_TRACKED,
  ) {}

  /** What was cached is dropped and the open consoles are told. Called once the step that wrote the change has committed, never before. */
  changed(): void {
    this.owed.clear();
    this.onChanged();
  }

  /** What the person is owed, oldest first. Reused for a few seconds. */
  async owedTo(personId: number): Promise<OwedGroupNotice[]> {
    const now = this.now();
    const hit = this.owed.get(personId);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.rows;
    const rows = (await this.storage.people.groupNoticesOwed(personId)).map((n): OwedGroupNotice => ({ ...n, byAdmin: byAdminOf(n), closeOnly: n.kind === 'removed' }));
    if (!this.owed.has(personId) && this.owed.size >= this.cap) this.owed.delete(this.owed.keys().next().value as number);
    this.owed.set(personId, { at: now, rows });
    return rows;
  }

  /** Acknowledges one notice, or for the removed person closes it. True when it was owed and now is not. Logged by id and name only, with no text. */
  async acknowledge(changeId: number, person: { id: number; name: string }, source: string): Promise<boolean> {
    const mine = (await this.owedTo(person.id)).find((n) => n.changeId === changeId);
    if (!(await this.storage.people.acknowledgeGroupNotice(changeId, person.id, this.now()))) return false;
    await this.storage.people.log('group_notice_acknowledged', `${person.name} ${mine?.closeOnly ? 'closed' : 'acknowledged'} a group notice`, source, this.now(), person.name);
    this.changed();
    return true;
  }

  /**
   * The callout of a notice, or null when a reporter shows none: the person removed is always told, an archive and an unarchive are told to every Admin and every member, and a member is told of an add,
   * remove, revoke or restore when an Admin made it. Content-free: names only.
   */
  static callout(n: GroupNotice): AdminNotice | null {
    if (n.kind === 'member' && !byAdminOf(n)) return null;
    const group = cut(n.groupName);
    const who = byAdminOf(n) ? adminWho(n.byName) : cut(n.byName);
    const at = n.t;
    const id = `gn-${n.changeId}`;
    let text: string;
    if (n.kind === 'removed') text = n.action === 'revoked' ? `${who} revoked your Podium access, which removed you from the group ${group}.` : `${who} removed you from the group ${group}.`;
    else if (n.action === 'archived' || n.action === 'unarchived') text = `${who} ${n.action} the group ${group}.`;
    else if (n.action === 'delete_requested' || n.action === 'delete_approved' || n.action === 'delete_refused' || n.action === 'delete_expired' || n.action === 'deleted') text = deleteCallout(n, group, who);
    else {
      const p = n.personName === null ? 'someone' : cut(n.personName);
      if (n.action === 'added') text = `${who} added ${p} to the group ${group}.`;
      else if (n.action === 'removed') text = `${who} removed ${p} from the group ${group}.`;
      else if (n.action === 'revoked') text = `${who} revoked ${p}’s access, which removed them from the group ${group}.`;
      else text = `${who} restored ${p}’s access, which put them back in the group ${group}.`;
    }
    return { id, at, text };
  }

  /** The callouts of a person's reporter sessions: at most three lines, newest kept, oldest first like every list of callouts, and the last says how many more wait in the console. */
  async noticesFor(personId: number): Promise<AdminNotice[]> {
    const lines = (await this.owedTo(personId)).flatMap((n) => GroupNotices.callout(n) ?? []);
    lines.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    if (lines.length <= LINES) return lines.reverse();
    const shown = lines.slice(0, LINES - 1);
    const rest = lines.slice(LINES - 1);
    shown.reverse();
    shown.push({ id: `gn-more-${rest.length}-${codeOf(rest.map((l) => l.id).join('|'))}`, at: rest[0]!.at, text: `${rest.length} more group notices are in the console.` });
    return shown;
  }
}
