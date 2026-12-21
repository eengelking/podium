// The notices of the project requests, flags and asks to maintain (#1404, SPEC 13.3 and 13.13, the board of the project requests, PROJECT.md "An Admin Never Reads in Silence"): what a requester is told of the outcome of
// a request, what the maintainers are told of a new request, a flag, a memory hidden by flags or cleared, and who is told of a member's ask to maintain a project. Each is a lower-right notice in the console (#1506) and
// a callout in the person's `podium-reporter` sessions, which goes to the person and never to the model. Words only: a project, a person, a memory's name, a count and a reason someone typed to be read by a person who is
// owed it. Never a memory's text.
//
// Every notice is stored (the brain store's project notices), so a restart loses none. A notice is owed for 30 days, and what `acknowledge` means is decided per kind, from how the access notices behave: the console's X hides
// a notice in this browser only (board Q11) and acknowledges nothing; a reporter callout keeps being shown while the notice is owed, as an access notice is. A notice ends when the thing it is about is settled:
// - the outcome of a request is acknowledged when its sender opens the request (`seen`), the one thing a person does to close it;
// - the notices of a request (sent, new), of an ask and of a flag are taken back by their key when the request is decided, the ask ends or the flags are cleared, so nobody is shown what is no longer so;
// - a confirmation that nothing is waiting on (flags cleared, an ask ended by another's appointment) stays its 30 days.
// The time is injected, so a test controls the clock.
import type { AdminNotice } from './chatAdminNotices.js';
import type { BrainRequest, ProjectNoticeRow } from '../storage/brainRows.js';
import type { AuditedBrain } from '../brain/memoryLog.js';

type ProjectNoticeKind =
  | 'request-sent' | 'request-new' | 'request-approved' | 'request-rejected' | 'request-stale'
  | 'flag' | 'hidden' | 'flags-cleared'
  | 'ask-sent' | 'ask-maintainer' | 'ask-admin' | 'ask-ended'
  | 'offer-new';

/** Where a notice's link goes: the console builds the address from these ids. */
export interface NoticeLink {
  label: string;
  page: 'request' | 'project' | 'memory' | 'offer';
  projectId: number;
  requestId?: string;
  memoryId?: string;
  offerId?: string;
}

/** What a notice says and where it goes, before it is given to anyone. `key` names what it is about, so that it is raised once for a person and one thing's notices are taken back together (`ask:<id>`, `request:<id>`). */
export interface NoticeIn {
  kind: ProjectNoticeKind;
  severity: 'info' | 'warning';
  projectId: number;
  project: string;
  /** The bold first sentence, and the rest. */
  head: string;
  rest: string;
  /** What `podium-reporter` shows the person in a session; the console's words when it is not given. */
  terminal?: string;
  link: NoticeLink | null;
  key?: string;
  /** For the requester's outcome: the request, so that opening it closes the notice. */
  requestId?: string;
  /** The memory it names, so a purge of that memory removes the notice. */
  memoryId?: string;
}

/** A notice as the console gets it. The id is the notice's own and never a person's. */
export interface ProjectNoticeView extends Omit<NoticeIn, 'terminal' | 'key' | 'memoryId'> {
  id: string;
  at: number;
  text: string;
}

export interface ProjectNoticeDeps {
  /** The brain's store for a call that is no one's touch of a memory (the notices hold a memory's name and never its text). */
  brain: () => AuditedBrain;
  /** A project's name; undefined when it is gone. */
  projectName: (projectId: number) => Promise<string | undefined>;
  now: () => number;
  /** Open consoles read their notices again. */
  changed: () => void;
  /** A notice that could not be stored never fails what raised it: it is said once. */
  warn: (what: string, err: unknown) => void;
}

/** What a stored notice kept of where it goes: the link, and the request it is about. */
interface Kept {
  link: NoticeLink | null;
  requestId?: string;
}

const keptOf = (row: ProjectNoticeRow): Kept => {
  try {
    const parsed = JSON.parse(row.linkJson ?? 'null') as Kept | null;
    return parsed && typeof parsed === 'object' ? parsed : { link: null };
  } catch {
    return { link: null };
  }
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export class ProjectNotices {
  constructor(private readonly d: ProjectNoticeDeps) {}

  /** Gives the notice to each of these people, once for each person and key. A failure to store it is said and never thrown. Open consoles are told something changed. */
  async tell(people: Iterable<number>, n: NoticeIn): Promise<void> {
    const personIds = [...new Set(people)];
    if (personIds.length === 0) return;
    const kept: Kept = { link: n.link, ...(n.requestId === undefined ? {} : { requestId: n.requestId }) };
    try {
      const made = await this.d.brain().raiseProjectNotice({
        personIds, kind: n.kind, projectId: n.projectId, severity: n.severity, head: n.head, rest: n.rest, ...(n.terminal === undefined ? {} : { terminal: n.terminal }),
        linkJson: JSON.stringify(kept), ...(n.key === undefined ? {} : { key: n.key }), ...(n.memoryId === undefined ? {} : { memoryId: n.memoryId }),
      }, this.d.now());
      if (made.length > 0) this.d.changed();
    } catch (err) {
      this.d.warn('a project notice could not be stored', err);
    }
  }

  /** Takes back every notice about this thing that nobody has acknowledged (an ask that was withdrawn, a request that was decided). */
  async withdraw(key: string): Promise<void> {
    try {
      if ((await this.d.brain().takeBackProjectNotices(key, this.d.now())) > 0) this.d.changed();
    } catch (err) {
      this.d.warn('project notices could not be taken back', err);
    }
  }

  /** The requester opened the request: the notices of its outcome are acknowledged. */
  async seen(personId: number, requestId: string): Promise<void> {
    const brain = this.d.brain();
    let any = false;
    for (const row of await brain.projectNoticesOwed(personId, this.d.now())) {
      if (keptOf(row).requestId === requestId && row.kind.startsWith('request-') && row.kind !== 'request-new' && row.kind !== 'request-sent') any = (await brain.acknowledgeProjectNotice(row.id, personId, this.d.now())) || any;
    }
    if (any) this.d.changed();
  }

  /** What the person is owed, newest first, as the console shows it. */
  async owedTo(personId: number): Promise<ProjectNoticeView[]> {
    const rows = await this.d.brain().projectNoticesOwed(personId, this.d.now());
    const names = new Map<number, string>();
    const views: ProjectNoticeView[] = [];
    for (const r of rows) {
      if (!names.has(r.projectId)) names.set(r.projectId, (await this.d.projectName(r.projectId)) ?? '');
      const kept = keptOf(r);
      views.push({
        id: r.id, at: r.createdAt, kind: r.kind as ProjectNoticeKind, severity: r.severity, projectId: r.projectId, project: names.get(r.projectId)!, head: r.head, rest: r.rest, text: `${r.head} ${r.rest}`,
        link: kept.link, ...(kept.requestId === undefined ? {} : { requestId: kept.requestId }),
      });
    }
    return views;
  }

  /** The notices as a person's reporter sessions show them: callouts that go to the person and never to the model, the words of a reporter's own when a notice has them. */
  async callouts(personId: number): Promise<AdminNotice[]> {
    return (await this.d.brain().projectNoticesOwed(personId, this.d.now())).map((r) => ({ id: r.id, at: r.createdAt, text: r.terminal ?? `${r.head} ${r.rest}`, severity: r.severity }));
  }
}

/** The words of the notices, in one place so that the board's wordings are read and tested together. `who` is a person's name as the notice names them. */
export const noticeWords = {
  requestSent(project: string, deciders: string, memory: string, link: NoticeLink, count: number): NoticeIn {
    return { kind: 'request-sent', severity: 'info', projectId: link.projectId, project, head: 'Request sent.', rest: `${deciders} ${count === 1 ? 'decides' : 'decide'} it. ${memory} is unchanged.`, link };
  },
  requestNew(who: string, project: string, kindWords: string, memory: string, link: NoticeLink): NoticeIn {
    return { kind: 'request-new', severity: 'info', projectId: link.projectId, project, head: `${who} sent a request to ${project}.`, rest: `${kindWords} ${memory}.`, link };
  },
  outcome(r: { id: string; action: BrainRequest['action']; projectId: number }, project: string, state: 'approved' | 'rejected' | 'stale', by: string, memory: string, o: { version?: number | null; reason?: string | null; agent?: string | null; memoryId?: string | null; from?: number | null; current?: number | null }): NoticeIn {
    const verb = r.action;
    // The words and the link of each outcome are board 5a's (#1680): an approved add or update opens the memory, and one that is out of date is sent again from the version the memory is at.
    const link: NoticeLink =
      state === 'approved' && o.memoryId && (r.action === 'add' || r.action === 'update')
        ? { label: 'Open the memory', page: 'memory', projectId: r.projectId, memoryId: o.memoryId }
        : state === 'stale' && o.memoryId && o.current
          ? { label: `Send it again from version ${o.current}`, page: 'memory', projectId: r.projectId, memoryId: o.memoryId }
          : { label: state === 'stale' ? 'Send it again' : 'Open the request', page: 'request', projectId: r.projectId, requestId: r.id };
    if (state === 'approved') {
      const ver = r.action === 'update' && o.version ? ` It is version ${o.version} now.` : '';
      const what = r.action === 'update' ? `your update to ${memory}` : `your request to ${verb} ${memory}`;
      return {
        kind: 'request-approved', severity: 'info', projectId: r.projectId, project, head: 'Your request was approved.', rest: `${by} approved ${what}.${ver}`, link, requestId: r.id,
        ...(o.agent ? { terminal: `Your agent ${o.agent} approved a request for ${project}, as you. ${memory}.${ver} It is in the project's log.` } : {}),
      };
    }
    if (state === 'rejected') return { kind: 'request-rejected', severity: 'info', projectId: r.projectId, project, head: 'Your request was rejected.', rest: `${by} rejected your request to ${verb} ${memory}. Reason: ${o.reason ?? ''}`, link, requestId: r.id };
    return { kind: 'request-stale', severity: 'warning', projectId: r.projectId, project, head: 'Your request is out of date.', rest: `${o.from && o.current ? `${memory} moved to version ${o.current} after you sent it from version ${o.from}.` : `${memory} changed after you sent it.`} A maintainer can only reject it.`, link, requestId: r.id };
  },
  flag(who: string, project: string, n: number, at: number, link: NoticeLink): NoticeIn {
    return { kind: 'flag', severity: 'warning', projectId: link.projectId, project, head: `${who} flagged a memory in ${project}.`, rest: `${n} of ${at} flags. At ${at} it is hidden from members and agents.`, link };
  },
  hidden(project: string, memory: string, n: number, link: NoticeLink): NoticeIn {
    return { kind: 'hidden', severity: 'warning', projectId: link.projectId, project, head: `${memory} in ${project} is hidden.`, rest: `${n} different people flagged it. Members and agents no longer get it until you clear the flags.`, link, terminal: `${memory} in ${project} is hidden after ${n} flags. Members and agents no longer get it until you clear the flags in the console.` };
  },
  cleared(who: string, project: string, memory: string, link: NoticeLink): NoticeIn {
    return { kind: 'flags-cleared', severity: 'info', projectId: link.projectId, project, head: `${who} cleared the flags on ${memory} in ${project}.`, rest: 'It is read again by members and agents.', link };
  },
  /** A flagger took back their own flag (#1675): told as a clearing is, with what is left of the flags, never why. */
  unflagged(who: string, project: string, memory: string, flaggers: number, limit: number, link: NoticeLink): NoticeIn {
    return { kind: 'flags-cleared', severity: 'info', projectId: link.projectId, project, head: `${who} took back their flag on ${memory} in ${project}.`, rest: flaggers === 0 ? 'It is read again by members and agents.' : `${flaggers} of ${limit} flags are left.`, link };
  },
  askSent(project: string, withMaintainers: boolean, link: NoticeLink, key: string): NoticeIn {
    return { kind: 'ask-sent', severity: 'info', projectId: link.projectId, project, head: 'Asked.', rest: withMaintainers ? `The maintainers and the Admins are told that you want to maintain ${project}.` : `The Admins are told that you want to maintain ${project}.`, link, key };
  },
  askMaintainer(who: string, project: string, link: NoticeLink, key: string): NoticeIn {
    return { kind: 'ask-maintainer', severity: 'info', projectId: link.projectId, project, head: `${who} asked to maintain ${project}.`, rest: 'An Admin appoints maintainers.', link, key };
  },
  askAdmin(who: string, project: string, maintainers: number, requests: number, link: NoticeLink, key: string): NoticeIn {
    const rest = maintainers === 0 ? `It has no maintainer, and ${plural(requests, 'request', 'requests')} wait${requests === 1 ? 's' : ''}.` : `It has ${plural(maintainers, 'maintainer', 'maintainers')}.`;
    return { kind: 'ask-admin', severity: 'info', projectId: link.projectId, project, head: `${who} asked to maintain ${project}.`, rest, link, key, terminal: `${who} asked to maintain ${project}. ${rest} Appoint a maintainer in the console${maintainers === 0 ? '' : ' if you want to'}.` };
  },
  /** A member offered the person a memory (#1405). It names the sender and the project and never the memory or its text, which another person wrote and the person reads in the Inbox under a warning. */
  offerNew(who: string, project: string, link: NoticeLink, key: string): NoticeIn {
    return {
      kind: 'offer-new', severity: 'info', projectId: link.projectId, project, head: `${who} offered you a memory in ${project}.`, rest: 'It waits in your Inbox for 30 days. Nothing reaches your agents until you save it.', link, key,
      terminal: `${who} offered you a memory in ${project}. It waits in your Inbox in the console for 30 days, and nothing reaches your agents until you save it.`,
    };
  },
  askEnded(project: string, appointed: string, link: NoticeLink): NoticeIn {
    return { kind: 'ask-ended', severity: 'info', projectId: link.projectId, project, head: `Your ask to maintain ${project} ended.`, rest: `${appointed} was appointed a maintainer.`, link };
  },
};
