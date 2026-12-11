// The notices of the project requests, flags and asks to maintain (#1404, SPEC 13.3 and 13.13, the board of the project requests, PROJECT.md "An Admin Never Reads in Silence"): what a requester is told of the outcome of
// a request, what the maintainers are told of a new request, a flag, a memory hidden by flags or cleared, and who is told of a member's ask to maintain a project. Each is a lower-right notice in the console (#1506) and
// a callout in the person's `podium-reporter` sessions, which goes to the person and never to the model. Words only: a project, a person, a memory's name, a count and a reason someone typed to be read by a person who is
// owed it. Never a memory's text.
//
// An event notice is kept in memory for `SHOWN_MS` and is lost when the server restarts: the console's X hides a notice in this browser only (DECISIONS of 2026-12-10, Q11), and nothing about a notice is stored but
// what the stores keep already. The one persistent notice is the requester's outcome, which the store keeps as an unseen outcome until the requester opens the request (`markOutcomeSeen`), so a restart loses its
// memory's name and no more. The time is injected, so a test controls the clock.
import type { AdminNotice } from './chatAdminNotices.js';
import type { BrainRequest } from '../storage/brainRows.js';

/** How long an event notice is kept. */
const PROJECT_NOTICE_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
/** The most event notices one person holds; a new one past it drops the oldest. */
const OWED_MAX = 100;
/** How long one look at a person's unseen outcomes is reused, so a report every few seconds does not read them every time. */
const CACHE_MS = 15_000;
/** The most unseen outcomes read for one person. */
const OUTCOMES_MAX = 50;
/** The most distinct people held at once. */
const MAX_TRACKED = 1000;

type ProjectNoticeKind =
  | 'request-sent' | 'request-new' | 'request-approved' | 'request-rejected' | 'request-stale'
  | 'flag' | 'hidden' | 'flags-cleared'
  | 'ask-sent' | 'ask-maintainer' | 'ask-admin' | 'ask-ended';

/** Where a notice's link goes: the console builds the address from these ids. */
export interface NoticeLink {
  label: string;
  page: 'request' | 'project' | 'memory';
  projectId: number;
  requestId?: string;
  memoryId?: string;
}

/** What a notice says and where it goes, before it is given to anyone. `key` names what it is about, so that one thing's notices can be taken back together (an ask that was withdrawn). */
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
}

/** A notice as the console gets it. The id is the notice's own and never a person's. */
export interface ProjectNoticeView extends Omit<NoticeIn, 'terminal' | 'key'> {
  id: string;
  at: number;
  text: string;
}

interface Stored extends NoticeIn {
  id: string;
  at: number;
}

export interface ProjectNoticeDeps {
  now: () => number;
  /** The requests of a person that ended and whose outcome they have not seen, with no text. */
  unseen: (personId: number) => Promise<BrainRequest[]>;
  /** A project's name; undefined when it is gone. */
  projectName: (projectId: number) => Promise<string | undefined>;
  /** Open consoles read their notices again. */
  changed: () => void;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The words of an outcome the store kept and the server forgot the details of (a restart): it names no memory when it cannot. */
function outcomeWords(r: BrainRequest, project: string): Pick<NoticeIn, 'kind' | 'severity' | 'head' | 'rest' | 'link'> {
  const what = r.action === 'add' ? 'your request to add a memory' : r.action === 'update' ? 'your request to update a memory' : r.action === 'remove' ? 'your request to remove a memory' : 'your request to link two memories';
  const link: NoticeLink = { label: 'Open the request', page: 'request', projectId: r.projectId, requestId: r.id };
  if (r.state === 'approved') return { kind: 'request-approved', severity: 'info', head: 'Your request was approved.', rest: `A maintainer of ${project} approved ${what}.`, link };
  if (r.state === 'rejected') return { kind: 'request-rejected', severity: 'info', head: 'Your request was rejected.', rest: `A maintainer of ${project} rejected ${what}.${r.decisionReason ? ` Reason: ${r.decisionReason}` : ''}`, link };
  return { kind: 'request-stale', severity: 'warning', head: 'Your request is out of date.', rest: `The memory changed after you sent ${what}. A maintainer can only reject it. Send it again from the new version.`, link: { ...link, label: 'Send it again' } };
}

export class ProjectNotices {
  private readonly held = new Map<number, Stored[]>();
  private readonly outcomes = new Map<number, { at: number; rows: BrainRequest[] }>();
  /** The words the server knew when a request was decided, for the notice of it: gone with a restart. */
  private readonly decided = new Map<string, NoticeIn>();
  private seq = 0;

  constructor(private readonly d: ProjectNoticeDeps) {}

  /** Gives the notice to each of these people. A person is given it once. Open consoles are told something changed. */
  tell(people: Iterable<number>, n: NoticeIn): void {
    const at = this.d.now();
    const to = new Set(people);
    for (const personId of to) {
      const list = this.held.get(personId) ?? [];
      if (!this.held.has(personId) && this.held.size >= MAX_TRACKED) this.held.delete(this.held.keys().next().value as number);
      list.push({ ...n, id: `pn-${++this.seq}`, at });
      if (list.length > OWED_MAX) list.splice(0, list.length - OWED_MAX);
      this.held.set(personId, list);
    }
    if (n.requestId !== undefined && (n.kind === 'request-approved' || n.kind === 'request-rejected' || n.kind === 'request-stale')) this.decided.set(n.requestId, n);
    if (this.decided.size > 1000) this.decided.delete(this.decided.keys().next().value as string);
    if (to.size > 0) {
      for (const personId of to) this.outcomes.delete(personId);
      this.d.changed();
    }
  }

  /** Takes back every notice that is about this thing (an ask that was withdrawn, or that ended). */
  withdraw(key: string): void {
    let any = false;
    for (const [personId, list] of this.held) {
      const kept = list.filter((n) => n.key !== key);
      if (kept.length !== list.length) {
        any = true;
        this.held.set(personId, kept);
      }
    }
    if (any) this.d.changed();
  }

  /** The requester opened the request: the notice of its outcome is closed. The store has recorded it as seen. */
  seen(personId: number, requestId: string): void {
    const list = this.held.get(personId);
    if (list) this.held.set(personId, list.filter((n) => n.requestId !== requestId));
    this.outcomes.delete(personId);
    this.decided.delete(requestId);
    this.d.changed();
  }

  /** What the person is owed, newest first: the event notices kept and the outcomes of their requests that they have not seen. */
  async owedTo(personId: number): Promise<ProjectNoticeView[]> {
    const now = this.d.now();
    const events = (this.held.get(personId) ?? []).filter((n) => now - n.at < PROJECT_NOTICE_SHOWN_MS);
    const known = new Set(events.flatMap((n) => (n.requestId === undefined ? [] : [n.requestId])));
    const views: ProjectNoticeView[] = events.map(({ key: _key, terminal: _terminal, ...n }) => ({ ...n, text: `${n.head} ${n.rest}` }));
    for (const r of await this.unseenOf(personId)) {
      if (known.has(r.id)) continue;
      const was = this.decided.get(r.id);
      const project = (await this.d.projectName(r.projectId)) ?? 'the project';
      const words = was ?? { ...outcomeWords(r, project), projectId: r.projectId, project, requestId: r.id };
      views.push({ kind: words.kind, severity: words.severity, projectId: r.projectId, project: words.project, head: words.head, rest: words.rest, link: words.link, requestId: r.id, id: `pn-out-${r.id}`, at: r.decidedAt ?? r.createdAt, text: `${words.head} ${words.rest}` });
    }
    return views.sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  }

  private async unseenOf(personId: number): Promise<BrainRequest[]> {
    const now = this.d.now();
    const hit = this.outcomes.get(personId);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.rows;
    const rows = (await this.d.unseen(personId)).slice(0, OUTCOMES_MAX);
    if (!this.outcomes.has(personId) && this.outcomes.size >= MAX_TRACKED) this.outcomes.delete(this.outcomes.keys().next().value as number);
    this.outcomes.set(personId, { at: now, rows });
    return rows;
  }

  /** The notices as a person's reporter sessions show them: callouts that go to the person and never to the model. */
  async callouts(personId: number): Promise<AdminNotice[]> {
    const mine = new Map((this.held.get(personId) ?? []).map((n) => [n.id, n]));
    return (await this.owedTo(personId)).map((n) => ({ id: n.id, at: n.at, text: mine.get(n.id)?.terminal ?? n.text }));
  }
}

/** The words of the notices, in one place so that the board's wordings are read and tested together. `who` is a person's name as the notice names them. */
export const noticeWords = {
  requestSent(project: string, deciders: string, memory: string, link: NoticeLink): NoticeIn {
    return { kind: 'request-sent', severity: 'info', projectId: link.projectId, project, head: 'Request sent.', rest: `${deciders} decide it. ${memory} is unchanged.`, link };
  },
  requestNew(who: string, project: string, kindWords: string, memory: string, link: NoticeLink): NoticeIn {
    return { kind: 'request-new', severity: 'info', projectId: link.projectId, project, head: `${who} sent a request to ${project}.`, rest: `${kindWords} ${memory}.`, link };
  },
  outcome(r: { id: string; action: BrainRequest['action']; projectId: number }, project: string, state: 'approved' | 'rejected' | 'stale', by: string, memory: string, o: { version?: number | null; reason?: string | null; agent?: string | null }): NoticeIn {
    const verb = r.action;
    const link: NoticeLink = { label: state === 'stale' ? 'Send it again' : 'Open the request', page: 'request', projectId: r.projectId, requestId: r.id };
    if (state === 'approved') {
      const ver = r.action === 'update' && o.version ? ` It is version ${o.version} now.` : '';
      const what = r.action === 'update' ? `your update to ${memory}` : `your request to ${verb} ${memory}`;
      return {
        kind: 'request-approved', severity: 'info', projectId: r.projectId, project, head: 'Your request was approved.', rest: `${by} approved ${what}.${ver}`, link, requestId: r.id,
        ...(o.agent ? { terminal: `Your agent ${o.agent} approved a request for ${project}, as you. ${memory}${ver} It is in the project's log.` } : {}),
      };
    }
    if (state === 'rejected') return { kind: 'request-rejected', severity: 'info', projectId: r.projectId, project, head: 'Your request was rejected.', rest: `${by} rejected your request to ${verb} ${memory}. Reason: ${o.reason ?? ''}`, link, requestId: r.id };
    return { kind: 'request-stale', severity: 'warning', projectId: r.projectId, project, head: 'Your request is out of date.', rest: `${memory} changed after you sent it. A maintainer can only reject it.`, link, requestId: r.id };
  },
  flag(who: string, project: string, memory: string, n: number, at: number, link: NoticeLink): NoticeIn {
    return { kind: 'flag', severity: 'info', projectId: link.projectId, project, head: `${who} flagged a memory in ${project}.`, rest: `${memory}. ${n} of ${at} flags. It is still visible.`, link };
  },
  hidden(project: string, memory: string, n: number, link: NoticeLink): NoticeIn {
    return { kind: 'hidden', severity: 'warning', projectId: link.projectId, project, head: `${memory} in ${project} is hidden.`, rest: `${n} different people flagged it. Members and agents no longer get it until you clear the flags.`, link, terminal: `${memory} in ${project} is hidden after ${n} flags. Members and agents no longer get it until you clear the flags in the console.` };
  },
  cleared(who: string, project: string, memory: string, link: NoticeLink): NoticeIn {
    return { kind: 'flags-cleared', severity: 'info', projectId: link.projectId, project, head: `${who} cleared the flags on ${memory} in ${project}.`, rest: 'It is read again by members and agents.', link };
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
  askEnded(project: string, appointed: string, link: NoticeLink): NoticeIn {
    return { kind: 'ask-ended', severity: 'info', projectId: link.projectId, project, head: `Your ask to maintain ${project} ended.`, rest: `${appointed} was appointed a maintainer.`, link };
  },
};
