// The requests to a project's maintainers, a maintainer's own acts on a project's memories, flags and the asks to maintain, behind the rules of SPEC 13.3 (#1404, DECISIONS 82 and 83, the board of the project requests).
// One service for both doors: the console (a signed-in person, an Admin among them) and an agent (a person's certificate and one of their live sessions). The routes of the two doors (`brainRequestRoutes.ts`) only read
// the credential into an `Actor` and call the methods here, so the rules are in one place:
// - the reader is decided from the credential, never from an argument. A request, memory or project the reader may not read is answered as one that is not there.
// - a member sends requests; a maintainer decides them and acts on the project's memories directly. A maintainer is a member appointed by an Admin, or an Admin who is a member (the store says which).
//   An Admin who is not a member reads the requests only after a confirmation, told to the maintainers, and decides nothing.
// - a maintainer's agent acts only with the per-reporter-and-project permission, with the reporter at Read and write, and never on a request from any session of its own person.
// - a rejection has a reason of 10 to 200 characters; a request made from a version that is not current cannot be approved.
// Every refusal is a `Refused` or a `BrainError`; the route answers it with its code. Nothing here holds a memory's text for longer than the call, and no notice names a memory's text.
import { BrainError, DECISION_REASON_MAX, DECISION_REASON_MIN, REQUEST_REASON_MAX, type BrainActor, type BrainContent, type BrainContentIn, type BrainReader, type BrainRequest, type BrainRequestAction, type BrainRequestState, type LogRequest, type MemoryRow, type ProjectAct } from '../storage/brainRows.js';
import type { MaintainAsk } from '../storage/projectRows.js';
import { warningCounts, warningsOf, type RequestWarning } from '../brain/requestWarnings.js';
import type { AuditedBrain, Toucher } from '../brain/memoryLog.js';
import { MEMORY_ID } from './brainCall.js';
import { Refused, checkContent, cleanReason, fieldsOf, invalid, isObject, mergedContent, removalReason, textField } from './brainMemoryRoutes.js';
import { noticeWords, type NoticeLink } from './projectNotices.js';
import { secretPatternNames } from './secretPatterns.js';
import { newestOf, type ChatViewer } from './chatTypes.js';
import type { ReadMark } from './chatAdminReads.js';
import type { PeerDeps } from './peerRoutes.js';
import { MAX_PAGE_SIZE } from '../storage/rows.js';

/** The people who made the call, as the rules need them. */
export interface Actor {
  personId: number;
  name: string;
  surface: 'console' | 'agent';
  /** An Admin signed in to the console: the agent of an Admin acts as the person and never as an Admin. */
  admin: boolean;
  viewer: ChatViewer | null;
  reader: BrainReader;
  /** Who a write is recorded for: the person, or the agent of the person. */
  author: BrainActor;
  toucher: Toucher;
  agent: { id: string; name: string; reporterKey: string } | null;
}

type Role = 'maintainer' | 'member' | 'reader';
export interface Scope {
  project: { id: number; name: string };
  role: Role;
}

const STATES: Record<'pending' | 'decided' | 'all', BrainRequestState[]> = { pending: ['open'], decided: ['approved', 'rejected', 'withdrawn', 'stale'], all: [] };
const SORTS = ['sent', 'memory', 'from', 'kind', 'state', 'decided', 'decidedBy', 'madeFrom'] as const;
type Sort = (typeof SORTS)[number];
/** The most requests a list reads, to filter, sort and page them: past it the oldest are left out. */
const LIST_CAP = 1000;
const PAGE_SIZES = [25, 50, 100];
const SEARCH_MAX = 200;
const NOT_A_MAINTAINER = 'Only a maintainer of this project decides its requests and changes its memories. A maintainer\'s agent needs the permission set in My reporters, and a reporter set to Read cannot use it.';
const NOT_A_MEMBER = 'You are not a member of this project, so you cannot read or send its requests. An Admin adds you to one of its groups.';
const ACTIONS: readonly string[] = ['add', 'update', 'remove', 'link'];
const LINK_KINDS: readonly string[] = ['related', 'supersedes'];

const notMember = (): Refused => new Refused(403, 'not-a-member', NOT_A_MEMBER);
const notMaintainer = (): Refused => new Refused(403, 'not-a-maintainer', NOT_A_MAINTAINER);
const noRequest = (): Refused => new Refused(404, 'not-found', 'No such request');
/** `links` on an add or an update of a project memory: a project memory is linked by a link request (SPEC 13.2), so the list is refused and not dropped. An empty list is no links. */
const linksByRequest = (): Refused => new Refused(400, 'links-by-link-request', 'Nothing was changed: a project memory is not linked in an add or an update, so links are not accepted here. Link it with a link request (action link, with the memory, its version, targetMemory and linkKind), and send the text change without links.');
const stale = (): Refused => new Refused(409, 'stale-request', 'This request is out of date: the memory changed after it was made. A maintainer can only reject it, and its sender can send it again from the new version.');

/** A request as the console and the tools get it: no proposed text. */
export interface RequestView {
  id: string;
  action: BrainRequestAction;
  projectId: number;
  memoryId: string | null;
  /** The memory's name: the proposed one while the request is open, else the memory's own now; null when neither is known. */
  name: string | null;
  requester: { id: number; name: string };
  /** The agent that sent it for the person, by the name it had; null for a person's own request. */
  requestedByAgentName: string | null;
  /** The agent that decided it for the person, by the name it had. */
  decidedByAgentName: string | null;
  mine: boolean;
  baseVersion: string | null;
  sourceMemory: string | null;
  targetMemory: string | null;
  linkKind: string | null;
  state: BrainRequestState;
  /** An open request whose memory moved on from the version it was made from: it can only be rejected. */
  stale: boolean;
  requestReason: string | null;
  decisionReason: string | null;
  createdAt: number;
  decidedAt: number | null;
  /** `person:<id>` or `agent:<id>`; the name of the person when it is one. */
  decidedBy: string | null;
  decidedByName: string | null;
  outcomeSeen: boolean;
  /** The ordinal of the version it was made from and of the memory's current one, as the console says 'Version N' (the first version is 1); null for an add that names no memory. */
  baseVersionNumber: number | null;
  currentVersionNumber: number | null;
  /** How many network addresses and home folder paths its text holds; null when the text is gone. */
  warnings: { address: number; path: number } | null;
}

/** One line of the log of a request (#1680): who and when, the version numbers and a rejection's reason. */
export interface RequestLogRow {
  t: number;
  outcome: LogRequest['outcome'];
  action: BrainRequestAction;
  person: string | null;
  agentName: string | null;
  fromVersion: number | null;
  /** For `approved`, the version the memory became; for `stale`, the version it had. */
  toVersion: number | null;
  reason: string | null;
}

/** One line of the panel of who can decide a request: a maintainer, or one of their agents (by the machine it reports from), whether they may decide it, and why not in words. */
export interface Decider {
  /** The id of the maintainer, so the console marks the signed-in person by id and never by name. */
  personId: number;
  person: string;
  agent: string | null;
  may: boolean;
  why: string;
}

/** The most maintainers the panel of who can decide lists. */
const DECIDERS_MAX = 25;

export interface ListQuery {
  state: 'pending' | 'decided' | 'all';
  mine: boolean;
  q: string;
  sort: Sort;
  dir: 1 | -1;
  page: number;
  pageSize: number;
}

export function listQueryOf(q: Record<string, unknown>): ListQuery {
  const one = (v: unknown): string => (typeof v === 'string' ? v : '');
  const state = one(q.state);
  if (state !== '' && state !== 'pending' && state !== 'decided' && state !== 'all') throw invalid('state is pending, decided or all');
  const sort = one(q.sort);
  if (sort !== '' && !(SORTS as readonly string[]).includes(sort)) throw invalid(`sort is ${SORTS.join(', ')}`);
  const search = one(q.q).trim();
  if (search.length > SEARCH_MAX) throw invalid(`q is at most ${SEARCH_MAX} characters`);
  const size = Number(q.pageSize);
  const page = Number(q.page);
  return {
    state: (state || 'pending') as ListQuery['state'],
    mine: one(q.mine) === '1',
    q: search.toLowerCase(),
    sort: (sort || (state === 'decided' ? 'decided' : 'sent')) as Sort,
    dir: one(q.dir) === 'asc' ? 1 : -1,
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
    pageSize: PAGE_SIZES.includes(size) ? size : 25,
  };
}

const words = (names: string[]): string => (names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);

export class BrainRequests {
  constructor(private readonly d: PeerDeps) {}

  private get fleet(): PeerDeps['fleet'] {
    return this.d.fleet;
  }
  private get projects(): PeerDeps['fleet']['storage']['projects'] {
    return this.fleet.storage.projects;
  }

  // ---- who the actor is and what they may do ----------------------------------------------------------------------------

  /** Whether the actor acts as a maintainer of the project: they are one, and an agent also has the permission and the reporter at Read and write (the Read check is the route's gate for a write). */
  async maintains(a: Actor, projectId: number): Promise<boolean> {
    return a.reader.memberOf.includes(projectId) && (await this.verdict({ personId: a.personId, reporterKey: a.agent?.reporterKey ?? null }, projectId, null)) === null;
  }

  /**
   * THE rule of who acts as a maintainer, and who may decide a request, in one place: what `maintains`, a decision and the list of who can decide a request all ask. It answers null when they may, else why not.
   * A person is a maintainer of the project (an Admin who is a member among them). Their agent also needs its reporter at Read and write and the permission set in My reporters for this project, and never decides what
   * any session of its own person sent (`requesterId`, none when no request is in question).
   */
  async verdict(who: { personId: number; reporterKey: string | null }, projectId: number, requesterId: number | null): Promise<'not-a-member' | 'not-a-maintainer' | 'read-only' | 'agent-permission' | 'own-request' | null> {
    if (!(await this.projects.memberOf(projectId, who.personId))) return 'not-a-member';
    if (!(await this.projects.maintainerOf(projectId, who.personId))) return 'not-a-maintainer';
    if (who.reporterKey === null) return null;
    if ((await this.fleet.storage.brainAccess.modeOf(who.reporterKey)).access !== 'readwrite') return 'read-only';
    if (!(await this.fleet.brain.agentMayMaintain(who.reporterKey, who.personId, projectId, (p, w) => this.projects.maintainerOf(p, w)))) return 'agent-permission';
    return requesterId === who.personId ? 'own-request' : null;
  }

  /** A reader that also reads the memories hidden by flags of the projects the actor maintains, which is how a maintainer clears them. */
  async readerOf(a: Actor): Promise<BrainReader> {
    const maintained: number[] = [];
    for (const id of a.reader.memberOf) if (await this.maintains(a, id)) maintained.push(id);
    return { ...a.reader, maintainerOf: maintained };
  }

  /** The names of a project's maintainers, and with none, whom a notice about it goes to. */
  async maintainerNames(projectId: number): Promise<string[]> {
    const told = await this.fleet.projectReads.told(projectId, null);
    if (told.empty) return [];
    return (await Promise.all(told.people.map(async (id) => (await this.fleet.storage.people.getPerson(id))?.name ?? ''))).filter((n) => n !== '');
  }

  /**
   * The project, and the role the actor has in it. A member is a maintainer or not. An Admin of the console who is not a member reads only: after a confirmation that names who will be told (`confirm`), recorded before
   * anything is answered, with the maintainers told while the read is open. Anyone else who is not a member is refused, and a project that is not there is the same refusal for them.
   */
  async scopeOf(a: Actor, projectId: number, confirm: boolean, memberOnly = false, mark?: () => Promise<ReadMark>): Promise<Scope> {
    const project = Number.isSafeInteger(projectId) && projectId > 0 ? await this.projects.get(projectId) : undefined;
    if (!project) throw a.admin ? new Refused(404, 'not-found', 'No such project') : notMember();
    const scope = { id: project.id, name: project.name };
    if (a.reader.memberOf.includes(project.id)) {
      // An Admin who is a member acts as a maintainer: the Admin log says it, and no one is told (DECISIONS 82).
      if (a.admin && a.viewer) await this.record(a.viewer, project.id);
      return { project: scope, role: (await this.maintains(a, project.id)) ? 'maintainer' : 'member' };
    }
    // A request, an ask and a change are a member's: an Admin who is not one is refused with no question asked.
    if (memberOnly || !a.admin || !a.viewer) throw notMember();
    if (!confirm) {
      const told = await this.maintainerNames(project.id);
      throw new Refused(409, 'confirm', told.length > 0
        ? `You are not a member of ${project.name}. Its maintainers, ${words(told)}, are told while you read, and a line stays in the project's record. Requests hold text that members proposed, so this counts as reading the project's memories, and opening one request also tells the member who sent it. Send the request again with confirm=1 once you have said yes.`
        : `You are not a member of ${project.name}, which has no maintainer, so its members and the other Admins are told while you read, and a line stays in the project's record. Requests hold text that members proposed, so this counts as reading the project's memories, and opening one request also tells the member who sent it. Send the request again with confirm=1 once you have said yes.`, { project: scope });
    }
    await this.record(a.viewer, project.id, 'requests', await mark?.());
    return { project: scope, role: 'reader' };
  }

  /** An Admin's read of a project's requests is recorded before it is answered: a member's in the Admin log, a non-member's with the maintainers told. A read that cannot be recorded is not made. */
  async record(v: ChatViewer, projectId: number, kind: 'requests' | 'memories' | 'flag-reason' = 'requests', mark?: ReadMark): Promise<void> {
    try {
      await this.fleet.projectReads.note(v, projectId, { kind }, false, mark);
    } catch (err) {
      this.d.logger.error('brain.read_not_recorded', `podium: an Admin read of a project could not be recorded: ${(err as Error).message}`, { reason: (err as Error).message });
      throw new Refused(503, 'not-recorded', 'This read cannot be recorded, so it was not made.');
    }
  }

  /**
   * An Admin who is not a member opens one request: its detail shows the sender's own words (the reason, the proposed text and a copy of the sender's personal memory), so the sender is told too, in the console and in
   * their reporter sessions, as when an Admin reads a person's memories (`memoryReads`, #1403). Recorded before anything is answered; a read that cannot be recorded is not made. A list shows no such words.
   */
  private async tellSender(a: Actor, requesterId: number, requesterName: string, requestId: string): Promise<void> {
    if (!a.viewer || requesterId === a.personId) return;
    try {
      await this.fleet.memoryReads.readPersonal(a.viewer, { id: requesterId, name: requesterName }, 'request', false, { items: [`r:${requestId}`] });
    } catch (err) {
      this.d.logger.error('brain.read_not_recorded', `podium: an Admin read of a request could not be recorded: ${(err as Error).message}`, { reason: (err as Error).message });
      throw new Refused(503, 'not-recorded', 'This read cannot be recorded, so it was not made.');
    }
  }

  /** The Admin log line of an act that has already been made. A line that cannot be written does not undo the act: the failure is logged with its kind and reason, never the line's words or any text. */
  private async logAct(kind: string, detail: string, actor: string): Promise<void> {
    try {
      await this.fleet.storage.people.log(kind, detail, 'podium', this.fleet.now(), actor);
    } catch (err) {
      this.d.logger.error('brain.act_not_logged', `podium: an Admin's act as a maintainer could not be put in the Admin log: ${(err as Error).message}`, { kind, reason: (err as Error).message });
    }
  }

  /** The person as the store records them, whoever acted: an agent acts for its person, and is named beside them. */
  private personActor(a: Actor): BrainActor {
    return { kind: 'person', id: String(a.personId), name: a.name };
  }

  /** The agent of a session as an actor, for a route that is not one of the requests' own. */
  agentActor(res: { locals: unknown }, reader: BrainReader, sessionId: string): Actor | null {
    return agentActorOf(this.d, res, reader, sessionId);
  }

  // ---- reading requests ---------------------------------------------------------------------------------------------------

  private async personName(ref: string | null): Promise<string | null> {
    const m = /^person:(\d{1,12})$/.exec(ref ?? '');
    return m ? ((await this.fleet.storage.people.getPerson(Number(m[1])))?.name ?? null) : null;
  }

  private async views(a: Actor, rows: BrainRequest[]): Promise<RequestView[]> {
    const brain = this.fleet.brainFor(a.toucher);
    const reader = await this.readerOf(a);
    const known = new Map((await this.fleet.brainSearch.summaries(reader, [...new Set(rows.flatMap((r) => (r.content === null && r.memoryId !== null ? [r.memoryId] : [])))])).map((s) => [s.id, s.name]));
    const out: RequestView[] = [];
    for (const r of rows) {
      const header = r.memoryId === null || r.state !== 'open' ? undefined : await brain.memoryHeader(r.memoryId);
      out.push({
        id: r.id, action: r.action, projectId: r.projectId, memoryId: r.memoryId, name: r.content?.name ?? r.memoryName ?? (r.memoryId === null ? null : (known.get(r.memoryId) ?? null)),
        requestedByAgentName: r.requestedByAgentName, decidedByAgentName: r.decidedByAgentName,
        requester: { id: r.requesterId, name: r.requesterName }, mine: r.requesterId === a.personId, baseVersion: r.baseVersion, sourceMemory: r.sourceMemory, targetMemory: r.targetMemory, linkKind: r.linkKind,
        state: r.state, stale: r.state === 'open' && r.action !== 'add' && (header === undefined || !['active', 'flagged'].includes(header.state) || header.versionId !== r.baseVersion),
        requestReason: r.requestReason, decisionReason: r.decisionReason, createdAt: r.createdAt, decidedAt: r.decidedAt, decidedBy: r.decidedBy, decidedByName: await this.personName(r.decidedBy),
        outcomeSeen: r.outcomeSeenAt !== null, warnings: r.content ? warningCounts(warningsOf(r.content)) : null, baseVersionNumber: null, currentVersionNumber: null,
      });
    }
    return out;
  }

  /** Puts the version ordinals on these views: how many versions the memory has had up to the one the request was made from, and how many it has now. Read from the memory's own history, once for each memory. */
  private async numbered(a: Actor, views: RequestView[], through?: AuditedBrain): Promise<RequestView[]> {
    // A list passes the store it read the page's text through, so a memory opened for both has one entry.
    const brain = through ?? this.fleet.brainFor(a.toucher);
    const history = new Map<string, string[]>();
    for (const v of views) {
      if (v.memoryId === null || history.has(v.memoryId)) continue;
      history.set(v.memoryId, (await brain.memoryVersions(v.memoryId)).map((x) => x.id).reverse());
    }
    return views.map((v) => {
      const ids = v.memoryId === null ? undefined : history.get(v.memoryId);
      const at = ids && v.baseVersion !== null ? ids.indexOf(v.baseVersion) : -1;
      return ids && ids.length > 0 ? { ...v, baseVersionNumber: at < 0 ? null : at + 1, currentVersionNumber: ids.length } : v;
    });
  }

  /** The requests of a project that the actor reads, filtered, searched, sorted and paged. A member reads their own only; a maintainer and an Admin who reads read all of them. */
  async list(a: Actor, projectId: number, q: ListQuery, confirm: boolean): Promise<{ scope: Scope; total: number; page: number; pageSize: number; rows: RequestView[]; counts: { pending: number; decided: number }; readOnly: boolean }> {
    // An Admin who reads without being a member gets the list made before the read is recorded, so the record is made from the very rows that are served; nothing is sent unless it is made.
    // A request sent or decided since the last look held is told again, once that look stopped being live (DECISIONS 98).
    let served: Awaited<ReturnType<BrainRequests['listOf']>> | undefined;
    const scope = await this.scopeOf(a, projectId, confirm, false, async () => {
      served = await this.listOf(a, [projectId], q.mine, q, true);
      return { newest: newestOf(served.rows, (r) => Math.max(r.createdAt, r.decidedAt ?? 0)) };
    });
    served ??= await this.listOf(a, [projectId], scope.role === 'member' || q.mine, q, scope.role === 'reader');
    return { scope, ...served, readOnly: scope.role === 'reader' };
  }

  /**
   * Every request in every project the person maintains (#1680, the board of My memories, section 18). Only those projects, which is the set `needs.requests` of the overview counts, so it is never an Admin's read
   * of a project they are not in; an Admin who is a member is on the Admin log, as for one project.
   */
  async listMaintained(a: Actor, q: ListQuery): Promise<{ projects: { id: number; name: string }[]; total: number; page: number; pageSize: number; rows: (RequestView & { projectName: string })[]; counts: { pending: number; decided: number } }> {
    const projects: { id: number; name: string }[] = [];
    for (const id of a.reader.memberOf) {
      if (!(await this.maintains(a, id))) continue;
      if (a.admin && a.viewer) await this.record(a.viewer, id);
      projects.push({ id, name: (await this.projects.get(id))?.name ?? '' });
    }
    const names = new Map(projects.map((p) => [p.id, p.name]));
    const out = await this.listOf(a, projects.map((p) => p.id), false, q, false);
    return { projects, ...out, rows: out.rows.map((r) => ({ ...r, projectName: names.get(r.projectId)! })) };
  }

  /** One page of the requests of these projects. `hidden` is the list of an Admin who reads without being a member. */
  private async listOf(a: Actor, projectIds: number[], own: boolean, q: ListQuery, hidden: boolean): Promise<{ total: number; page: number; pageSize: number; rows: RequestView[]; counts: { pending: number; decided: number } }> {
    const brain = this.fleet.brainFor(a.toucher);
    // The text of a request is read only where the list needs it. A search or a sort by memory goes by the name a request proposes, which an update that renames holds only in its text, so those read every row's text (and each
    // memory they are about gets its `open` entry, for the text was read). Any other list sorts and pages on what is stored beside the text, and reads the text of the rows on its page alone.
    const everyText = q.q !== '' || q.sort === 'memory';
    const fetch = async (states: BrainRequestState[], cap: number): Promise<BrainRequest[]> => {
      const rows: BrainRequest[] = [];
      for (const projectId of projectIds) {
        for (let page = 1, read = 0; read < cap; page++) {
          const got = await brain.listRequests({ projectId, ...(own ? { requesterId: a.personId } : {}), states }, { page, pageSize: MAX_PAGE_SIZE }, { withContent: everyText });
          rows.push(...got.rows);
          read += got.rows.length;
          if (page * got.pageSize >= got.total) break;
        }
      }
      return rows.sort((x, y) => y.createdAt - x.createdAt).slice(0, cap);
    };
    const count = async (states: BrainRequestState[]): Promise<number> => {
      let n = 0;
      for (const projectId of projectIds) n += (await brain.listRequests({ projectId, ...(own ? { requesterId: a.personId } : {}), states }, { page: 1, pageSize: 1 })).total;
      return n;
    };
    // A list shows names, kinds, states and counts. The sender's own reason, and the name an add request proposes, are their content, so an Admin who reads without being a member gets them only in a request's detail, which tells the sender. The label replaces the name before the search and the sort, so neither can be probed for it.
    const shape = (v: RequestView): RequestView => (hidden ? { ...v, requestReason: null, ...(v.action === 'add' ? { name: 'a new memory' } : {}) } : v);
    const rows = (await this.views(a, await fetch(STATES[q.state], LIST_CAP))).map(shape);
    const pending = q.state === 'pending' ? rows.length : await count(['open']);
    const decided = q.state === 'decided' ? rows.length : await count(STATES.decided);
    const hit = q.q === '' ? rows : rows.filter((r) => [r.name ?? '', r.requester.name, r.decidedByName ?? ''].some((t) => t.toLowerCase().includes(q.q)));
    const key = (r: RequestView): string | number => {
      switch (q.sort) {
        case 'memory': return (r.name ?? '').toLowerCase();
        case 'from': return r.requester.name.toLowerCase();
        case 'kind': return r.action;
        case 'state': return r.state;
        case 'decided': return r.decidedAt ?? 0;
        case 'decidedBy': return (r.decidedByName ?? r.decidedBy ?? '').toLowerCase();
        case 'madeFrom': return r.baseVersion ?? '';
        default: return r.createdAt;
      }
    };
    const sorted = [...hit].sort((x, y) => (key(x) < key(y) ? -q.dir : key(x) > key(y) ? q.dir : 0) || y.createdAt - x.createdAt || x.id.localeCompare(y.id));
    const last = Math.max(1, Math.ceil(sorted.length / q.pageSize));
    const page = Math.min(q.page, last);
    let shown = sorted.slice((page - 1) * q.pageSize, page * q.pageSize);
    if (!everyText && shown.length > 0) {
      const texts = new Map((await brain.requestsWithText(shown.map((v) => v.id))).map((r) => [r.id, r]));
      const read = new Map((await this.views(a, shown.flatMap((v) => (texts.has(v.id) ? [texts.get(v.id)!] : [])))).map((v) => [v.id, shape(v)]));
      shown = shown.map((v) => read.get(v.id) ?? v);
    }
    return { total: sorted.length, page, pageSize: q.pageSize, rows: await this.numbered(a, shown, brain), counts: { pending, decided } };
  }

  /** One request with what a maintainer needs to decide it: the proposed text, the text it was made from and the current text, the warnings, and what the actor may do with it. */
  async detail(a: Actor, requestId: string, confirm: boolean): Promise<{
    request: RequestView; project: { id: number; name: string }; proposed: BrainContent | null; base: BrainContent | null; current: { version: string; content: BrainContent } | null; warnings: RequestWarning[]; canDecide: boolean; readOnly: boolean; reasons: { approve: string | null }; deciders: Decider[]; currentBy: { name: string; t: number } | null; log: RequestLogRow[];
  }> {
    const brain = this.fleet.brainFor(a.toucher);
    const found = MEMORY_ID.test(requestId) ? await brain.getRequest(requestId, { withContent: true }) : undefined;
    if (!found) throw noRequest();
    // A person who is not a member, and one who is a member but did not send it and does not maintain the project, read nothing of it: it is not found.
    const member = a.reader.memberOf.includes(found.projectId);
    if (!member && !a.admin) throw noRequest();
    // The memory as it is served below, read first so the record is made from it: an edit of it, or a decision since the last read, is newer content.
    const memoryId = found.memoryId;
    const current = memoryId === null ? undefined : (await brain.memoryView(memoryId)) ?? undefined;
    // Another request is a read of something else, and the maintainers and its sender are told again; this one again, with nothing newer in it, is not (DECISIONS 98).
    const scope = await this.scopeOf(a, found.projectId, confirm, false, async () => ({ items: [`r:${found.id}`], newest: Math.max(found.createdAt, found.decidedAt ?? 0, current?.updatedAt ?? 0) }));
    if (scope.role === 'member' && found.requesterId !== a.personId) throw noRequest();
    if (scope.role === 'reader') await this.tellSender(a, found.requesterId, found.requesterName, found.id);
    const [view] = await this.numbered(a, await this.views(a, [found]));
    // A maintainer who opens an open request that is out of date is who noticed it: the memory's log says so, once (#1680).
    if (view!.stale && scope.role === 'maintainer') await brain.outOfDate(found);
    const live = current?.current && (current.state === 'active' || current.state === 'flagged') ? current : undefined;
    // The text the request was made from, whenever the memory has moved since (or is gone): the diff of an update, and what a remove or a link was about.
    const moved = found.action !== 'add' && found.baseVersion !== null && (!live || found.baseVersion !== live.versionId);
    const base = moved ? (await brain.memoryVersion(found.baseVersion!))?.content ?? null : null;
    const why = found.state !== 'open' ? 'decided' : await this.verdict({ personId: a.personId, reporterKey: a.agent?.reporterKey ?? null }, found.projectId, found.requesterId);
    return {
      request: view!, project: scope.project, proposed: found.content, base,
      current: live?.current ? { version: live.current.id, content: live.current.content } : null,
      warnings: found.content ? warningsOf(found.content) : [], canDecide: why === null, readOnly: scope.role === 'reader',
      reasons: { approve: view!.stale ? 'out-of-date' : why === null || why === 'decided' ? null : why === 'agent-permission' ? 'not-a-maintainer' : why },
      deciders: await this.deciders(a, found, scope.role === 'reader'),
      // Who made the version the memory is at, and when, which a request that is out of date names (#1680). Not for an Admin who only reads.
      currentBy: live?.current && scope.role !== 'reader' ? { name: live.current.authorName, t: live.current.t } : null,
      // An Admin who is not a member gets no more here than before the log was added.
      log: scope.role === 'reader' ? [] : await this.requestLog(a, view!),
    };
  }

  /** The "Log of this request" (#1680, board sheet 4b): sent, noticed out of date, then how it ended, oldest first. Who and when come from the request, the version numbers from the memory log. */
  private async requestLog(a: Actor, v: RequestView): Promise<RequestLogRow[]> {
    await this.fleet.memoryLog.flush();
    const entries = await this.fleet.brainFor(a.toucher).requestLog(v.id);
    const noted = (outcome: LogRequest['outcome']) => entries.find((e) => e.request?.outcome === outcome);
    const from = noted('sent')?.request?.fromVersion ?? v.baseVersionNumber;
    const row = (t: number, outcome: LogRequest['outcome'], person: string | null, agentName: string | null, toVersion: number | null, reason: string | null = null): RequestLogRow => ({ t, outcome, action: v.action, person, agentName, fromVersion: v.action === 'add' ? null : from, toVersion, reason });
    const rows = [row(v.createdAt, 'sent', v.requester.name, v.requestedByAgentName, null)];
    for (const e of entries.filter((x) => x.act === 'out-of-date')) {
      const who = e.personId === null ? null : ((await this.fleet.storage.people.getPerson(e.personId))?.name ?? null);
      rows.push(row(e.t, 'stale', who, e.agentName, e.request?.toVersion ?? null));
    }
    if (v.state !== 'open') rows.push(row(v.decidedAt!, v.state, v.decidedByName, v.decidedByAgentName, noted(v.state)?.request?.toVersion ?? null, v.decisionReason));
    return rows;
  }

  /**
   * Who may decide this request and, for each, why not, for the panel of the console (board sheet 4): the project's maintainers, each as the person and then each of their reporters' agents, with the one rule (`verdict`) that
   * a decision is held to. An Admin who is reading without being a member is listed last, as reading only. Names only: a person's name and a machine's.
   */
  private async deciders(a: Actor, found: BrainRequest, reading: boolean): Promise<Decider[]> {
    const wording = { 'not-a-member': 'not a member of the project', 'not-a-maintainer': 'not a maintainer of the project', 'read-only': 'the reporter is set to Read', 'agent-permission': 'agent permission is off', 'own-request': 'the agent may not decide a request from its own person', decided: 'decided already' } as const;
    const people: { id: number; name: string }[] = [];
    for (let page = 1; people.length < DECIDERS_MAX; page++) {
      const got = await this.projects.maintainersOf(found.projectId, { page, pageSize: MAX_PAGE_SIZE });
      people.push(...got.rows.map((m) => ({ id: m.id, name: m.name })));
      if (page * got.pageSize >= got.total) break;
    }
    const out: Decider[] = [];
    for (const p of people.sort((x, y) => x.name.localeCompare(y.name) || x.id - y.id).slice(0, DECIDERS_MAX)) {
      const entry = async (agent: string | null, reporterKey: string | null): Promise<Decider> => {
        const why = found.state !== 'open' ? 'decided' : await this.verdict({ personId: p.id, reporterKey }, found.projectId, found.requesterId);
        const sent = agent === null && p.id === found.requesterId && why === null;
        return { personId: p.id, person: p.name, agent, may: why === null, why: why !== null ? wording[why] : sent ? 'sent this request, which a person may decide' : '' };
      };
      out.push(await entry(null, null));
      for (const r of (await this.fleet.peers.reporters.ofOwner(p.id)).filter((x) => !x.adminSecret).sort((x, y) => x.machine.localeCompare(y.machine) || x.key.localeCompare(y.key))) out.push(await entry(r.machine, r.key));
    }
    if (reading) out.push({ personId: a.personId, person: a.name, agent: null, may: false, why: 'an Admin who is not a member reads only' });
    return out;
  }

  // ---- sending ------------------------------------------------------------------------------------------------------------

  /** What a body sends, read and checked: the action, the memory, the version it was made from and the text. */
  private async proposal(a: Actor, projectId: number, body: unknown): Promise<{
    action: BrainRequestAction; memoryId: string | null; content: BrainContentIn | undefined; sourceMemory?: string; targetMemory?: string; linkKind?: 'related' | 'supersedes'; reason?: string; memory: string; version?: string;
  }> {
    if (!isObject(body)) throw invalid('The request is a JSON object');
    const action = body.action;
    if (typeof action !== 'string' || !ACTIONS.includes(action)) throw invalid('action is add, update, remove or link');
    const act = action as BrainRequestAction;
    // Stored as one cleaned line, on the request and on a memory an approved removal trashes, so it is that line which is measured and scanned (#1697).
    const reason = cleanReason(textField(body, 'reason'), REQUEST_REASON_MAX, `reason is at most ${REQUEST_REASON_MAX} characters`,
      (patterns) => `Nothing was sent: the reason looks like it holds a secret (${patterns}). Remove it and send again.`);
    if ((act === 'add' || act === 'update') && body.links !== undefined && !(Array.isArray(body.links) && body.links.length === 0)) throw linksByRequest();
    const out = { action: act, memoryId: null as string | null, content: undefined as BrainContentIn | undefined, ...(reason ? { reason } : {}), memory: '' };
    const brain = this.fleet.brainFor(a.toucher);
    const reader = a.reader;
    const limits = await brain.brainLimits();
    if (act === 'add') {
      if (typeof body.memoryId === 'string') throw invalid('A request to add names no memory');
      const source = body.sourceMemory;
      if (source !== undefined) {
        if (typeof source !== 'string' || !MEMORY_ID.test(source)) throw new Refused(404, 'not-found', 'No such memory');
        const header = await brain.memoryHeader(source);
        if (!header || header.kind !== 'personal' || header.ownerId !== a.personId || !(header.state === 'active' || header.state === 'flagged') || (a.surface === 'agent' && header.projectId !== null && header.projectId !== reader.projectId)) throw new Refused(404, 'not-found', 'No such memory');
        const seen = textField(body, 'version');
        if (seen !== undefined && seen !== header.versionId) throw stale();
        const view = await brain.memoryView(source);
        return { ...out, sourceMemory: source, memory: view?.current?.content.name ?? '', ...(seen === undefined ? {} : { version: seen }) };
      }
      const f = fieldsOf(body);
      if (f.type === undefined || f.name === undefined || f.description === undefined || f.body === undefined) throw invalid('A request to add proposes a type, a name, a description and a body');
      const content = mergedContent(f, { type: f.type, name: f.name, description: f.description, body: f.body, tags: [], resources: [] });
      checkContent(content, limits);
      return { ...out, content, memory: content.name };
    }
    const memoryId = body.memoryId;
    if (typeof memoryId !== 'string' || !MEMORY_ID.test(memoryId)) throw new Refused(404, 'not-found', 'No such memory');
    const view = await brain.memoryView(memoryId);
    // A memory the reader may not read, one of another project, and one in the trash are one answer: not found. The store checks hidden memories again, in the transaction that writes.
    if (!view?.current || view.kind !== 'project' || view.projectId !== projectId || !['active', 'flagged'].includes(view.state)) throw new Refused(404, 'not-found', 'No such memory');
    const version = textField(body, 'version');
    if (version === undefined) throw invalid('A request names the version it was made from: open the memory and send its version');
    if (version !== view.versionId) throw stale();
    const named = { ...out, memoryId, memory: view.current.content.name, version };
    if (act === 'update') {
      const f = fieldsOf(body);
      const content = mergedContent(f, view.current.content);
      checkContent(content, limits, view.current.content);
      return { ...named, content };
    }
    if (act === 'link') {
      const target = body.targetMemory;
      if (typeof target !== 'string' || !MEMORY_ID.test(target)) throw new Refused(404, 'not-found', 'No such memory');
      if (typeof body.linkKind !== 'string' || !LINK_KINDS.includes(body.linkKind)) throw invalid('linkKind is related or supersedes');
      return { ...named, targetMemory: target, linkKind: body.linkKind as 'related' | 'supersedes' };
    }
    return named;
  }

  /** What a request would warn of, without sending it: for the console to say so before the person presses send. */
  async preview(a: Actor, projectId: number, body: unknown): Promise<{ warnings: RequestWarning[]; stale: boolean }> {
    await this.scopeOf(a, projectId, false, true);
    try {
      const p = await this.proposal(a, projectId, body);
      const text = p.content ?? (p.sourceMemory ? (await this.fleet.brainFor(a.toucher).memoryView(p.sourceMemory))?.current?.content : undefined);
      return { warnings: text ? warningsOf(text) : [], stale: false };
    } catch (err) {
      if (err instanceof Refused && err.code === 'stale-request') return { warnings: [], stale: true };
      throw err;
    }
  }

  /** A member sends a request, bound to the version it was made from. The maintainers are told, and so is the sender, that it was sent. */
  async submit(a: Actor, projectId: number, body: unknown): Promise<{ request: RequestView; warnings: RequestWarning[] }> {
    const scope = await this.scopeOf(a, projectId, false, true);
    const p = await this.proposal(a, projectId, body);
    const brain = this.fleet.brainFor(a.toucher);
    // The request binds to exactly the version the sender submitted, in the store's own transaction: a memory that moved in between is out of date, never bound to the newer version.
    const request = await brain.openRequest({
      action: p.action, memoryId: p.memoryId, projectId, requesterId: a.personId, requesterName: a.name, ...(p.version === undefined ? {} : { baseVersion: p.version }), ...(a.agent ? { agent: { id: a.agent.id, name: a.agent.name } } : {}),
      ...(p.content ? { content: p.content } : {}), ...(p.sourceMemory ? { sourceMemory: p.sourceMemory } : {}), ...(p.targetMemory ? { targetMemory: p.targetMemory, linkKind: p.linkKind } : {}),
      ...(p.reason ? { requestReason: p.reason } : {}), reader: a.reader,
    }, this.fleet.now()).catch((err: unknown) => {
      throw err instanceof BrainError && err.code === 'version-mismatch' ? stale() : err;
    });
    const full = await brain.getRequest(request.id, { withContent: true });
    const memory = p.memory || full?.content?.name || 'the memory';
    const link: NoticeLink = { label: 'Open the request', page: 'request', projectId, requestId: request.id };
    const key = `request:${request.id}`;
    const names = await this.maintainerNames(projectId);
    const sent = noticeWords.requestSent(scope.project.name, names.length > 0 ? words(names) : '', memory, link, names.length);
    if (names.length === 0) sent.rest = `It waits until an Admin appoints a maintainer. ${memory} is unchanged.`;
    await this.fleet.projectNotices.tell([a.personId], { ...sent, key });
    const who = (await this.fleet.projectReads.told(projectId, a.personId)).people;
    const kindWords = p.action === 'add' ? 'To add' : p.action === 'update' ? 'To update' : p.action === 'remove' ? 'To remove' : 'To link';
    await this.fleet.projectNotices.tell(who, { ...noticeWords.requestNew(a.name, scope.project.name, kindWords, memory, link), key });
    const [view] = await this.views(a, full ? [full] : [request]);
    return { request: view!, warnings: full?.content ? warningsOf(full.content) : [] };
  }

  // ---- deciding -----------------------------------------------------------------------------------------------------------

  /**
   * A maintainer approves or rejects a request. A rejection has a reason of 10 to 200 characters. A request made from a version that is not current is out of date: the store ends it `stale`, applies nothing, and this
   * answers `stale-request`. An agent decides only with the permission and never a request from its own person. The requester is told in the console and in `podium-reporter`.
   */
  async decide(a: Actor, requestId: string, body: unknown): Promise<{ request: RequestView; stale: boolean; applied: { memoryId: string; version: string | null } | null }> {
    if (!isObject(body)) throw invalid('The decision is a JSON object');
    const outcome = body.outcome === 'approve' || body.outcome === 'approved' ? 'approved' : body.outcome === 'reject' || body.outcome === 'rejected' ? 'rejected' : null;
    if (outcome === null) throw invalid('outcome is approve or reject');
    const reason = textField(body, 'reason')?.trim();
    if (outcome === 'rejected' && (reason === undefined || reason.length < DECISION_REASON_MIN || reason.length > DECISION_REASON_MAX)) throw invalid(`A rejection has a reason of ${DECISION_REASON_MIN} to ${DECISION_REASON_MAX} characters, which the sender is told`);
    if (outcome === 'approved' && reason !== undefined && reason !== '') throw invalid('Only a rejection has a reason');
    if (reason && secretPatternNames(reason).length > 0) throw new Refused(422, 'secret-found', `Nothing was decided: the reason looks like it holds a secret (${secretPatternNames(reason).join(', ')}). Remove it and send again.`);
    const brain = this.fleet.brainFor(a.toucher);
    const found = MEMORY_ID.test(requestId) ? await brain.getRequest(requestId, { withContent: true }) : undefined;
    if (!found) throw noRequest();
    const member = a.reader.memberOf.includes(found.projectId);
    // Someone who may not read the project's requests at all finds none. A member who did not send it and does not maintain the project finds none either.
    if (!member && !a.admin) throw noRequest();
    // An Admin who is not a member reads and decides nothing here; a person who is a maintainer but whose agent has no permission is refused, not told the request is missing. The agent of a person never decides what any
    // session of its own person sent (SPEC 13.3); a person decides their own agent's, and their own.
    const why = member ? await this.verdict({ personId: a.personId, reporterKey: a.agent?.reporterKey ?? null }, found.projectId, found.requesterId) : 'not-a-member';
    if (why === 'own-request') throw new Refused(403, 'own-request', 'An agent never decides a request that its own person sent. Ask another maintainer, or decide it yourself in the console.');
    if (why === 'not-a-maintainer' && found.requesterId !== a.personId) throw noRequest();
    if (why !== null) throw notMaintainer();
    const sent = textField(body, 'version');
    if (sent !== undefined && sent !== found.baseVersion) throw stale();
    const project = (await this.projects.get(found.projectId))?.name ?? '';
    const memory = found.memoryName ?? found.content?.name ?? 'the memory';
    // The decision is the person's: an agent that made it for them is kept beside it (the request's `decidedByAgent`), and the memory log names both.
    const done = await brain.decideRequest(found.id, outcome, this.personActor(a), this.fleet.now(), { ...(outcome === 'rejected' ? { reason: reason! } : {}), ...(a.agent ? { agent: { id: a.agent.id, name: a.agent.name } } : {}) });
    if (a.admin && a.viewer) await this.logAct('project_request_decided', `${a.viewer.actor} ${done.state === 'approved' ? 'approved' : done.state === 'rejected' ? 'rejected' : 'could not approve (out of date)'} a request in ${project}, as a maintainer`, a.viewer.actor);
    const state = done.state === 'approved' ? 'approved' : done.state === 'stale' ? 'stale' : 'rejected';
    const versions = done.applied ? (await brain.memoryVersions(done.applied.id)).length : null;
    // Whoever was told that this request waits is not shown it any more.
    await this.fleet.projectNotices.withdraw(`request:${found.id}`);
    // A pin that waits on it holds the memory it made, or is released (#1515).
    await this.fleet.chat.pins.memoryService?.requestEnded(done);
    if (found.requesterId !== a.personId) {
      // What the notice links to and names: the memory the approval made or changed, and, out of date, the versions it moved between.
      // They are named only for a memory that is still there and did move: one that was deleted has nothing to send again from.
      const header = state === 'stale' && found.memoryId ? await brain.memoryHeader(found.memoryId) : undefined;
      const [view] = header && ['active', 'flagged'].includes(header.state) ? await this.numbered(a, await this.views(a, [done]), brain) : [undefined];
      const seen = view && view.currentVersionNumber !== view.baseVersionNumber ? view : undefined;
      await this.fleet.projectNotices.tell([found.requesterId], noticeWords.outcome(found, project, state, a.agent ? `${a.name}'s agent ${a.agent.name}` : a.name, memory, { version: versions, reason: done.decisionReason, agent: null, memoryId: done.applied?.id ?? found.memoryId, from: seen?.baseVersionNumber, current: seen?.currentVersionNumber }));
    }
    // The person whose agent decided is told in their own session, as them.
    if (a.agent && state === 'approved') await this.fleet.projectNotices.tell([a.personId], { ...noticeWords.outcome(found, project, 'approved', a.name, memory, { version: versions, agent: a.agent.name }), head: `Your agent ${a.agent.name} approved a request.`, rest: `${project}: ${memory}${found.action === 'update' && versions ? `, now version ${versions}` : ''}. It is in the project's log.`, requestId: undefined });
    const [view] = await this.views(a, [done]);
    return { request: view!, stale: state === 'stale', applied: done.applied ? { memoryId: done.applied.id, version: done.applied.versionId } : null };
  }

  /** The sender takes a request back while it is open. */
  async withdraw(a: Actor, requestId: string): Promise<RequestView> {
    const brain = this.fleet.brainFor(a.toucher);
    const found = MEMORY_ID.test(requestId) ? await brain.getRequest(requestId) : undefined;
    if (!found || found.requesterId !== a.personId) throw noRequest();
    const done = await brain.decideRequest(found.id, 'withdrawn', this.personActor(a), this.fleet.now(), a.agent ? { agent: { id: a.agent.id, name: a.agent.name } } : {});
    await this.fleet.projectNotices.withdraw(`request:${found.id}`);
    // A pin that waits on it is released: the sender took the request back (#1515).
    await this.fleet.chat.pins.memoryService?.requestEnded(done);
    return (await this.views(a, [done]))[0]!;
  }

  /** The sender opened the outcome: it is recorded once, and the notice of it closes. */
  async seen(a: Actor, requestId: string): Promise<void> {
    if (!MEMORY_ID.test(requestId)) throw noRequest();
    try {
      await this.fleet.brainFor(a.toucher).markOutcomeSeen(requestId, a.personId, this.fleet.now());
    } catch (err) {
      if (err instanceof BrainError && err.code === 'not-found') throw noRequest();
      throw err;
    }
    await this.fleet.projectNotices.seen(a.personId, requestId);
  }

  // ---- a maintainer's own acts ----------------------------------------------------------------------------------------

  /** Refuses unless the actor acts as a maintainer of the project. */
  async mustMaintain(a: Actor, projectId: number): Promise<void> {
    if (!(await this.maintains(a, projectId))) throw notMaintainer();
  }

  /**
   * A proposal as a maintainer's own act: it applies at once, by the person or, with the permission, by their agent, and the memory log names the agent and the person (SPEC 13.7). The same body as a request;
   * a copy of one of the maintainer's personal memories (`sourceMemory`) is added to the project as a project memory, and the personal one stays.
   */
  async apply(a: Actor, projectId: number, body: unknown): Promise<{ memoryId: string | null; version: string | null; edgeId: string | null; changed: boolean }> {
    const scope = await this.scopeOf(a, projectId, false, true);
    if (scope.role !== 'maintainer') throw notMaintainer();
    const p = await this.proposal(a, projectId, body);
    const brain = this.fleet.brainFor(a.toucher);
    const by: BrainActor = a.agent ? { kind: 'agent', id: a.agent.id, name: a.agent.name } : a.author;
    let content = p.content;
    let source: { memoryId: string; versionId: string } | undefined;
    if (p.sourceMemory) {
      const own = (await brain.memoryView(p.sourceMemory))?.current;
      if (!own) throw new Refused(404, 'not-found', 'No such memory');
      content = { ...own.content, resources: own.content.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) };
      source = { memoryId: p.sourceMemory, versionId: own.id };
    }
    const act: ProjectAct = p.action === 'add' ? { action: 'add', projectId, content: content!, ...(source ? { source } : {}) }
      : p.action === 'update' ? { action: 'update', memoryId: p.memoryId!, version: p.version!, content: content! }
      // An agent has to say why, as for a delete of its person's own, and the words are kept on the memory it removes (#1697). A person's stay out, as before.
      : p.action === 'remove' ? { action: 'remove', memoryId: p.memoryId!, version: p.version!, ...(a.agent ? { reason: removalReason(p.reason) } : {}) }
      : { action: 'link', memoryId: p.memoryId!, targetMemory: p.targetMemory!, linkKind: p.linkKind! };
    const out = await brain.actProject(act, by, this.fleet.now()).catch((err: unknown) => {
      throw err instanceof BrainError && err.code === 'version-mismatch' ? stale() : err;
    });
    await this.loggedAct(a, projectId, `${p.action === 'add' ? 'added' : p.action === 'update' ? 'updated' : p.action === 'remove' ? 'removed' : 'linked'} a project memory`);
    return { memoryId: out.memory?.id ?? p.memoryId, version: out.memory?.versionId ?? null, edgeId: out.edge?.id ?? null, changed: out.changed };
  }

  /** The Admin log says an Admin who is a member acted as a maintainer, with the project and what, never a memory's text. */
  async loggedAct(a: Actor, projectId: number, what: string): Promise<void> {
    if (!a.admin || !a.viewer) return;
    const name = (await this.projects.get(projectId))?.name ?? '';
    await this.logAct('project_memory_changed', `${a.viewer.actor} ${what} in ${name}, as a maintainer`, a.viewer.actor);
  }

  // ---- flags -------------------------------------------------------------------------------------------------------------

  /** A flag on a project memory goes to its maintainers; the third different person's hides it, which is a notice of its own. The flagger is not told of their own flag. */
  async flagged(a: Actor, memoryId: string, r: { memory: MemoryRow; flaggers: number; added: boolean; becameHidden: boolean }): Promise<void> {
    if (r.memory.kind !== 'project' || r.memory.projectId === null || !r.added) return;
    const projectId = r.memory.projectId;
    const brain = this.fleet.brainFor(a.toucher);
    const [project, memory, limits, told] = await Promise.all([this.projects.get(projectId), brain.memoryView(memoryId), brain.brainLimits(), this.fleet.projectReads.told(projectId, a.personId)]);
    const name = memory?.current?.content.name ?? 'a memory';
    const link: NoticeLink = { label: 'Open the memory', page: 'memory', projectId, memoryId };
    // One notice for each flagger and memory, so that the clearing takes back exactly these.
    await this.fleet.projectNotices.tell(told.people, { ...noticeWords.flag(a.name, project?.name ?? '', r.flaggers, limits.flagsToHide, link), key: `flag:${memoryId}:${a.personId}`, memoryId });
    if (r.becameHidden) await this.fleet.projectNotices.tell(told.people, { ...noticeWords.hidden(project?.name ?? '', name, r.flaggers, { ...link, label: 'Review it' }), key: `hidden:${memoryId}`, memoryId });
  }

  /** An unsafe vote is its person's flag too: it is told as a flag is when it added one, whether or not it was the flag that first marked the memory (`flagAdded`, not `flagged`). A vote that changed nothing, or that added no flag, tells no one. */
  async voted(a: Actor, memoryId: string, r: { event: string; flagAdded: boolean; flaggers: number; becameHidden: boolean }): Promise<void> {
    if (r.event === 'unchanged' || !r.flagAdded) return;
    const header = await this.fleet.brainFor(a.toucher).memoryHeader(memoryId);
    if (header) await this.flagged(a, memoryId, { memory: header, flaggers: r.flaggers, added: true, becameHidden: r.becameHidden });
  }

  /** The people who flag a memory now, by id, read before the flags are cleared so that the notices of those flags can be taken back. A maintainer's read of who flagged is theirs (the project log); nothing of it is answered. */
  async flaggerIds(a: Actor, memoryId: string): Promise<number[]> {
    return MEMORY_ID.test(memoryId) ? (await this.fleet.brainFor(a.toucher).flaggers(memoryId)).map((x) => x.personId) : [];
  }

  /** A maintainer cleared the flags: the notices of those flags and of the hiding are taken back, and the other maintainers are told it is done, with no names of the flaggers. */
  async cleared(a: Actor, memory: MemoryRow, flaggers: number[] = []): Promise<void> {
    if (memory.kind !== 'project' || memory.projectId === null) return;
    for (const id of flaggers) await this.fleet.projectNotices.withdraw(`flag:${memory.id}:${id}`);
    await this.fleet.projectNotices.withdraw(`hidden:${memory.id}`);
    const brain = this.fleet.brainFor(a.toucher);
    const [project, view, told] = await Promise.all([this.projects.get(memory.projectId), brain.memoryView(memory.id), this.fleet.projectReads.told(memory.projectId, a.personId)]);
    await this.fleet.projectNotices.tell(told.people, { ...noticeWords.cleared(a.name, project?.name ?? '', view?.current?.content.name ?? 'a memory', { label: 'Open the memory', page: 'memory', projectId: memory.projectId, memoryId: memory.id }), memoryId: memory.id });
  }

  /** A person took back their own flag of a project memory: the notice of that flag is taken back, a hiding that no longer holds is taken back, and the maintainers are told, with no word of why (#1675). */
  async unflagged(a: Actor, memory: MemoryRow, r: { removed: boolean; flaggers: number }): Promise<void> {
    if (memory.kind !== 'project' || memory.projectId === null || !r.removed) return;
    await this.fleet.projectNotices.withdraw(`flag:${memory.id}:${a.personId}`);
    const brain = this.fleet.brainFor(a.toucher);
    const [project, view, limits, told] = await Promise.all([this.projects.get(memory.projectId), brain.memoryView(memory.id), brain.brainLimits(), this.fleet.projectReads.told(memory.projectId, a.personId)]);
    if (r.flaggers < limits.flagsToHide) await this.fleet.projectNotices.withdraw(`hidden:${memory.id}`);
    await this.fleet.projectNotices.tell(told.people, { ...noticeWords.unflagged(a.name, project?.name ?? '', view?.current?.content.name ?? 'a memory', r.flaggers, limits.flagsToHide, { label: 'Open the memory', page: 'memory', projectId: memory.projectId, memoryId: memory.id }), memoryId: memory.id });
  }

  /** A vote's flag was taken back (the vote was withdrawn or changed away from unsafe): the same notices as taking the flag back (#1675). */
  async flagTakenBack(a: Actor, memoryId: string, flaggers: number): Promise<void> {
    const header = await this.fleet.brainFor(a.toucher).memoryHeader(memoryId);
    if (header) await this.unflagged(a, header, { removed: true, flaggers });
  }

  // ---- asks to maintain -------------------------------------------------------------------------------------------------

  /** The people an ask is told to: every Admin, and the maintainers when the project has any. Never the asker. */
  private async askRecipients(projectId: number, asker: number): Promise<{ admins: number[]; maintainers: number[] }> {
    const admins = new Set<number>();
    const groupId = await this.fleet.storage.people.administratorsGroupId();
    if (groupId !== null) {
      for (let page = 1; ; page++) {
        const got = await this.fleet.storage.people.membersOfGroup(groupId, { page, pageSize: MAX_PAGE_SIZE });
        for (const m of got.rows) if (m.revokedAt === null) admins.add(m.id);
        if (page * got.pageSize >= got.total) break;
      }
    }
    const told = await this.fleet.projectReads.told(projectId, null);
    const maintainers = told.empty ? [] : told.people.filter((id) => !admins.has(id));
    admins.delete(asker);
    return { admins: [...admins].sort((x, y) => x - y), maintainers: maintainers.filter((id) => id !== asker) };
  }

  /** A member asks to maintain a project, offered whether or not it has maintainers. It changes nobody's role: an Admin appoints. */
  async ask(a: Actor, projectId: number): Promise<MaintainAsk> {
    const scope = await this.scopeOf(a, projectId, false, true);
    const ask = await this.projects.askToMaintain(projectId, a.personId, this.fleet.now());
    const key = `ask:${ask.id}`;
    const [told, requests, maintainers] = await Promise.all([this.askRecipients(projectId, a.personId), this.fleet.brainFor(a.toucher).listRequests({ projectId, states: ['open'] }, { page: 1, pageSize: 1 }), this.fleet.projectReads.told(projectId, null)]);
    const count = maintainers.empty ? 0 : maintainers.people.length;
    const link: NoticeLink = { label: 'Open the project', page: 'project', projectId };
    await this.fleet.projectNotices.tell([a.personId], noticeWords.askSent(scope.project.name, count > 0, link, key));
    await this.fleet.projectNotices.tell(told.maintainers, noticeWords.askMaintainer(a.name, scope.project.name, link, key));
    await this.fleet.projectNotices.tell(told.admins, noticeWords.askAdmin(a.name, scope.project.name, count, requests.total, { ...link, label: 'Appoint a maintainer' }, key));
    return ask;
  }

  /** The person takes their ask back: it ends, and the notices of it are taken back from the Admins and the maintainers. */
  async withdrawAsk(a: Actor, projectId: number): Promise<MaintainAsk> {
    await this.scopeOf(a, projectId, false, true);
    const ask = await this.projects.withdrawAsk(projectId, a.personId, this.fleet.now());
    await this.fleet.projectNotices.withdraw(`ask:${ask.id}`);
    return ask;
  }
}

/** The signed-in person of the console as an actor: their own memories of every project and those of the projects they are a member of. */
export function consoleActorOf(me: { id: number; name: string; viewer: ChatViewer; reader: BrainReader; author: BrainActor }): Actor {
  return { personId: me.id, name: me.name, surface: 'console', admin: me.viewer.admin, viewer: me.viewer, reader: me.reader, author: me.author, toucher: { personId: me.id }, agent: null };
}

/**
 * The agent of a session as an actor, from what the brain's gate decided (`res.locals.brainGrant`, which names the reporter the permission is set for): the person, and the agent the server gave the session. Null when the session
 * is not live or the credential is not a person's, which the caller answers as no such session.
 */
export function agentActorOf(d: PeerDeps, res: { locals: unknown }, reader: BrainReader, sessionId: string): Actor | null {
  const live = d.fleet.peers.messages.live(sessionId);
  const grant = (res.locals as { brainGrant?: { reporterKey: string } }).brainGrant;
  const id = d.identityOf(res as Parameters<PeerDeps['identityOf']>[0]);
  if (!live || !grant || id.kind !== 'person') return null;
  const agent = { id: String(live.agentId), name: live.name };
  return {
    personId: reader.personId, name: id.person.name, surface: 'agent', admin: false, viewer: null, reader, author: { kind: 'agent', ...agent },
    toucher: { personId: reader.personId, agent, sessionId }, agent: { ...agent, reporterKey: grant.reporterKey },
  };
}
