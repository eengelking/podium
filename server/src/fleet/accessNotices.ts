// The notices of a change to who can read a project, and the join, read and leave alert, as a person is owed them (#1433, SPEC 13.13, DECISIONS 83). The stores write the notices in the transaction of each change, and the
// alert when an Admin gives access up; this puts them in words, merges the removal from a group that has a channel into one notice, and gives the callouts of the person's reporter sessions. Nothing here holds
// a memory or any text a person wrote: a notice names a project, a group, a person and who did it, and an alert adds counts. The time is injected, so a test controls the clock.
import type { AdminNotice } from './chatAdminNotices.js';
import { adminWho, projectList, utcStamp } from './credentialReplacements.js';
import { GroupNotices, byAdminOf, cut, type OwedGroupNotice } from './groupNotices.js';
import { codeOf } from './requestReads.js';
import { ACCESS_ALERT_SHOWN_MS, type AccessAlertOwed, type AccessAlertRow, type AccessVia } from '../storage/accessAlertRows.js';
import type { ProjectRecordRow } from '../storage/projectRows.js';
import type { AccessNoticeOwed, AccessNoticeSeverity } from '../storage/accessNoticeRows.js';
import type { Storage } from '../storage/types.js';

/** The lines a session is shown at most; the rest is counted. */
const LINES = 3;
/** The most people the cache holds; a new one past it drops the oldest. */
const MAX_TRACKED = 1000;
/** How long one look at what a person is owed is reused, so a report every few seconds does not read it every time. */
const CACHE_MS = 15_000;
/** What an alert says of itself, the same for each of them: nobody dismisses it. */
const ALERT_STAYS = 'Stays for 30 days. It cannot be dismissed.';

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The people a change reached, in the words of a sentence: "Its 4 people". */
const people = (n: number): string => plural(n, 'person', 'people');

/** Who did it, as every other notice names them: "Dana (an Admin)", the admin secret as "Admin", and the server as itself. */
const whoDid = (n: { byId: number | null; byName: string }): string => (byAdminOf(n) ? adminWho(n.byName) : cut(n.byName));

/** A project's name in a sentence about its memories: "podium’s memories". */
const memoriesOf = (project: string): string => `${cut(project)}’s memories`;

/**
 * What a notice says, with no time. `you` is the person whose access changed, told as themselves; the others are told of that person by name. A sentence of "Dana (an Admin)" is the one every notice uses,
 * and a group's name is written as the group has it, in lowercase. For a group assigned or removed the number of people it reached is in `affected`.
 */
export function accessWords(n: AccessNoticeOwed): string {
  const by = whoDid(n);
  const you = n.kind === 'person';
  const p = memoriesOf(n.projectName);
  const proj = cut(n.projectName);
  const group = n.groupName === null ? 'a' : `the ${cut(n.groupName)}`;
  const grp = `${group} group`;
  const who = n.personName === null ? 'someone' : cut(n.personName);
  const Who = who.charAt(0).toUpperCase() + who.slice(1);
  const keeps = n.keepsName === null ? null : cut(n.keepsName);
  const self = n.byId !== null && n.byId === n.personId;
  switch (n.action) {
    case 'person-added':
      if (you) return `${by} added you to ${grp}. You can now read ${p}.`;
      return self ? `${by} added themselves to ${grp}. ${Who} can now read ${p} and is a maintainer of it.` : `${by} added ${who} to ${grp}. ${Who} can now read ${p}.`;
    case 'person-removed':
      if (you) return keeps === null ? `${by} removed you from ${grp}. You can no longer read ${p}.` : `${by} removed you from ${grp}. You still have access to ${p} through the ${keeps} group.`;
      return keeps === null ? `${by} removed ${who} from ${grp}. ${Who} can no longer read ${p}.` : `${by} removed ${who} from ${grp}. ${Who} still has access to ${p} through the ${keeps} group.`;
    case 'person-created':
      return you ? `${by} created you in ${grp}. You can now read ${p}.` : `${by} created the person ${who} in ${grp}. ${Who} can now read ${p}.`;
    case 'person-revoked':
      return you ? `${by} revoked your Podium access. You can no longer read ${p}.` : `${by} revoked ${who}’s access. ${Who} can no longer read ${p}.`;
    case 'person-restored':
      return you ? `${by} restored your Podium access. You can now read ${p}.` : `${by} restored ${who}’s access. ${Who} can now read ${p}.`;
    case 'person-deleted':
      return `${by} deleted the person ${who}, who could read ${p}.`;
    case 'group-assigned':
      return you ? `${by} assigned ${proj} to ${grp}, which you are in. You can now read its memories.` : `${by} assigned ${proj} to ${grp}. Its ${people(n.affected)} can now read ${p}.`;
    case 'group-removed': {
      if (you) return keeps === null ? `${by} removed ${proj} from ${grp}, which you are in. You can no longer read its memories.` : `${by} removed ${proj} from ${grp}, which you are in. You still have access to its memories through the ${keeps} group.`;
      const left = `${by} removed ${proj} from ${grp}. ${people(n.affected)} can no longer read ${p}.`;
      return keeps === null || n.personName === null ? left : `${left} ${Who} still has access through the ${keeps} group.`;
    }
    case 'maintainer-appointed':
      return you ? `${by} appointed you a maintainer of ${proj}. You can now change its memories and decide requests.` : `${by} appointed ${who} a maintainer of ${proj}. ${Who} can now change its memories and decide requests.`;
    case 'maintainer-removed':
      return you ? `${by} removed you as a maintainer of ${proj}. You can still read its memories and send requests.` : `${by} removed ${who} as a maintainer of ${proj}. ${Who} can still read its memories and send requests.`;
    default:
      // An archive and an unarchive of a group keep a line in the record of each project it gives. They tell nobody here: the group's own notice does.
      return `${by} changed who can read ${p}.`;
  }
}

/** How long after the access was given, in the alert's words: "11 minutes", "3 hours". */
export function laterWords(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'less than a minute';
  if (min < 60) return plural(min, 'minute', 'minutes');
  return plural(Math.floor(min / 60), 'hour', 'hours');
}

/** What the Admin read, in the alert's words: "4 memories in podium", or, when only searches and loads were made, "podium’s memories". */
const readWords = (a: AccessAlertRow): string => (a.memories > 0 ? `read ${plural(a.memories, 'memory', 'memories')} in ${cut(a.projectName)}` : `searched ${memoriesOf(a.projectName)}`);

/**
 * The alert in words, split where the notice draws its bold first sentence. It names who gave the access, to whom and how, what was read, and when it was given up, and says why it is shown. The way in is `via`:
 * the Admin put themselves in a group, or another Admin put them in; a project was assigned to a group they are in; a person was created; a group was unarchived.
 */
export function alertWords(a: AccessAlertRow): { head: string; rest: string; text: string } {
  const by = whoDid({ byId: a.byId, byName: a.byName });
  const person = a.byId !== null && a.byId === a.personId ? null : `${cut(a.personName)} (an Admin)`;
  const group = a.groupName === null ? 'a group' : `the ${cut(a.groupName)} group`;
  const later = laterWords(a.t - a.gainedAt);
  const read = readWords(a);
  const proj = cut(a.projectName);
  let head: string;
  switch (a.via) {
    case 'self':
      head = `${by} added themselves to ${group}, ${read}, and left ${later} later.`;
      break;
    case 'group':
      head = `${person ?? by} was added to ${group}${person === null ? '' : ` by ${by}`}, ${read}, and was removed ${later} later.`;
      break;
    case 'assign':
      head = person === null ? `${by} assigned ${proj} to ${group === 'a group' ? 'a group they are in' : `${group}, which they are in`}, ${read}, and removed it ${later} later.` : `${by} assigned ${proj} to ${group}, which ${person} is in. ${cut(a.personName)} ${read}, and ${proj} was removed from it ${later} later.`;
      break;
    case 'create':
      head = `${by} created ${person === null ? 'a person' : `the person ${person}`} in ${group} who ${read}, and removed them ${later} later.`;
      break;
    default:
      head = `${by} unarchived ${group}, ${person === null ? 'which they are in' : `which ${person} is in`}, ${read}, and archived it again ${later} later.`;
  }
  const rest = 'This sequence avoids the normal read notice.';
  return { head, rest, text: `${head} ${rest}` };
}

/** The words of an alert as the project record keeps its line: the project's id and name are the record's own. */
export function recordAlertWords(r: Extract<ProjectRecordRow, { source: 'alert' }>, project: string, projectId: number): { head: string; rest: string; text: string } {
  return alertWords({
    id: r.seq, t: r.t, personId: r.personId, personName: r.personName, projectId, projectName: project, via: r.via as AccessVia, groupId: r.groupId, groupName: r.groupName, byId: r.byId, byName: r.byName, gainedAt: r.gainedAt, reads: r.reads, memories: r.memories,
  });
}

/** A notice as the console gets it. Ids are the notice's own, never a person's. */
interface AccessNoticeView {
  /** The notice's own id. A combined notice (below) has the first of its ids. */
  id: number;
  /** Every access notice this one stands for: a removal from a group that gave several projects is one notice. */
  ids: number[];
  at: number;
  action: AccessNoticeOwed['action'];
  /** Why the person is told: it is their own access (`person`), or they are a `maintainer`, or a `member` or an `admin` of a project with no maintainer. */
  kind: AccessNoticeOwed['kind'];
  severity: AccessNoticeSeverity;
  projectId: number;
  project: string;
  groupId: number | null;
  group: string | null;
  /** The person whose access changed, by name; null when a group's people changed. */
  person: string | null;
  by: string;
  byAdmin: boolean;
  affected: number;
  kept: number;
  keepsName: string | null;
  /** The notice in words, without the time, which the console draws from `at`. */
  text: string;
  /** For a removal from a group that has a channel: the group notice (`/group-notices/:id/acknowledge`) it is one notice with. Closing the notice acknowledges it. */
  acknowledge: number | null;
}

/** An alert as the console gets it: Critical, with the `stays` line, and nobody dismisses it. */
interface AccessAlertView {
  id: number;
  at: number;
  /** Why the person is told. */
  kind: AccessAlertOwed['kind'];
  severity: 'critical';
  project: string;
  projectId: number;
  /** The Admin the alert is about. */
  person: string;
  by: string;
  via: AccessAlertOwed['via'];
  group: string | null;
  gainedAt: number;
  reads: number;
  memories: number;
  head: string;
  rest: string;
  text: string;
  stays: string;
  dismissible: false;
  /** When it leaves the page: 30 days after it was raised. Its record line stays. */
  until: number;
}

export interface OwedAccess {
  notices: AccessNoticeView[];
  alerts: AccessAlertView[];
  /** The group notices (`/group-notices`) that are part of a combined notice here, which the group list leaves out. */
  merged: number[];
}

const viewOf = (n: AccessNoticeOwed, ids: number[], text: string, severity: AccessNoticeSeverity, acknowledge: number | null): AccessNoticeView => ({
  id: n.id, ids, at: n.t, action: n.action, kind: n.kind, severity, projectId: n.projectId, project: n.projectName, groupId: n.groupId, group: n.groupName, person: n.personName, by: n.byName, byAdmin: byAdminOf(n),
  affected: n.affected, kept: n.kept, keepsName: n.keepsName, text, acknowledge,
});

/** The removal from a group that has a channel, in one notice: the channel's sentence and the access's together, for the projects the person lost and the ones they still have another way. */
function combinedWords(g: OwedGroupNotice, rows: readonly AccessNoticeOwed[]): string {
  const lost = rows.filter((r) => r.keepsName === null).map((r) => r.projectName);
  const kept = rows.filter((r) => r.keepsName !== null);
  const by = whoDid(g);
  const memories = lost.length === 1 ? memoriesOf(lost[0]!) : `the memories of ${projectList(lost)}`;
  // A group of fewer than two people has no channel, and its notice does not speak of one (#1433).
  const reads = g.hasChannel ? ` You can no longer read ${lost.length === 0 ? 'its channel' : `its channel or ${memories}`}.` : lost.length === 0 ? '' : ` You can no longer read ${memories}.`;
  const keeps = kept.map((r) => ` You still have access to ${memoriesOf(r.projectName)} through the ${cut(r.keepsName!)} group.`).join('');
  return `You were removed from ${cut(g.groupName)} by ${by}.${reads}${keeps}${g.hasChannel ? ' What you wrote stays in the channel.' : ''}`;
}

export class AccessNotices {
  private readonly owed = new Map<number, { at: number; got: OwedAccess }>();

  /** `changed` is called when what a console shows may have moved, so open consoles read again. */
  constructor(
    private readonly storage: Pick<Storage, 'accessNotices' | 'accessAlerts'>,
    private readonly groups: GroupNotices,
    private readonly now: () => number,
    private readonly onChanged: () => void = () => {},
    private readonly cap = MAX_TRACKED,
  ) {}

  /** Counts every drop of the cache, so a read that began before a drop is never stored after it (it may hold what the change has since replaced). */
  private generation = 0;

  /** What was cached is dropped, because a group notice it merges with changed. */
  drop(): void {
    this.generation++;
    this.owed.clear();
  }

  /** What was cached is dropped and the open consoles are told. Called once the step that wrote the change has committed, never before. */
  changed(): void {
    this.drop();
    this.onChanged();
  }

  /**
   * What the person is owed, newest first: the notices of access changes (with a removal from a group that has a channel in one notice) and the alerts. Reused for a few seconds. A notice is owed for 30 days
   * and an alert is shown for 30 days after it was raised; neither is read after that.
   */
  async owedTo(personId: number): Promise<OwedAccess> {
    return (await this.read(personId)).got;
  }

  private async read(personId: number): Promise<{ at: number; got: OwedAccess }> {
    const now = this.now();
    const hit = this.owed.get(personId);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit;
    const started = this.generation;
    const [rows, alerts, channel] = await Promise.all([this.storage.accessNotices.owedTo(personId, now), this.storage.accessAlerts.owedTo(personId, now), this.groups.owedTo(personId)]);
    const byChange = new Map(channel.filter((g) => g.kind === 'removed' && g.action === 'removed').map((g) => [g.changeId, g]));
    const notices: AccessNoticeView[] = [];
    const merged: number[] = [];
    const joined = new Map<number, AccessNoticeOwed[]>();
    for (const n of rows) {
      const g = n.kind === 'person' && n.action === 'person-removed' && n.changeId !== null ? byChange.get(n.changeId) : undefined;
      if (g) joined.set(g.changeId, [...(joined.get(g.changeId) ?? []), n]);
      else notices.push(viewOf(n, [n.id], accessWords(n), n.severity, null));
    }
    for (const [changeId, list] of joined) {
      const g = byChange.get(changeId)!;
      const first = list[0]!;
      merged.push(changeId);
      notices.push(viewOf(first, list.map((r) => r.id), combinedWords(g, list), 'critical', changeId));
    }
    notices.sort((a, b) => b.at - a.at || b.id - a.id);
    const views: AccessAlertView[] = alerts.map((a) => {
      const w = alertWords(a);
      return {
        id: a.id, at: a.t, kind: a.kind, severity: 'critical', project: a.projectName, projectId: a.projectId, person: a.personName, by: a.byName, via: a.via, group: a.groupName, gainedAt: a.gainedAt, reads: a.reads, memories: a.memories,
        head: w.head, rest: w.rest, text: w.text, stays: ALERT_STAYS, dismissible: false, until: a.t + ACCESS_ALERT_SHOWN_MS,
      };
    });
    const got = { at: now, got: { notices, alerts: views, merged } };
    // A change that committed while this read was in flight dropped the cache: what was read may be from before it, so it is answered but not kept.
    if (this.generation !== started) return got;
    if (!this.owed.has(personId) && this.owed.size >= this.cap) this.owed.delete(this.owed.keys().next().value as number);
    this.owed.set(personId, got);
    return got;
  }

  /** The callouts of a person's reporter sessions: the group notices that are not part of a combined notice, the access notices and the alerts, which go to the person only and never to the model. */
  async callouts(personId: number): Promise<AdminNotice[]> {
    const { got } = await this.read(personId);
    const merged = new Set(got.merged);
    const lines: AdminNotice[] = [];
    for (const g of await this.groups.owedTo(personId)) {
      const line = merged.has(g.changeId) ? null : GroupNotices.callout(g);
      if (line) lines.push(line);
    }
    for (const n of got.notices) lines.push(stamped(`an-${n.ids.join('-')}`, n.at, n.text));
    for (const a of got.alerts) lines.push({ id: `aal-${a.id}`, at: a.at, text: a.text });
    return lines;
  }

  /** The callouts as a session shows them: at most three lines, newest kept, oldest first like every list of callouts, and the last says how many more wait in the console. */
  async noticesFor(personId: number): Promise<AdminNotice[]> {
    const lines = await this.callouts(personId);
    lines.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    if (lines.length <= LINES) return lines.reverse();
    const shown = lines.slice(0, LINES - 1);
    const rest = lines.slice(LINES - 1);
    shown.reverse();
    shown.push({ id: `an-more-${rest.length}-${codeOf(rest.map((l) => l.id).join('|'))}`, at: rest[0]!.at, text: `${rest.length} more notices are in the console.` });
    return shown;
  }
}

/** A callout with its time in UTC at the end, and where it is, so a reporter that knows its machine's time replaces it (#1434). */
function stamped(id: string, at: number, sentence: string): AdminNotice {
  const stamp = utcStamp(at);
  return { id, at, text: `${sentence} ${stamp}.`, span: [sentence.length + 1, sentence.length + 1 + stamp.length] };
}
