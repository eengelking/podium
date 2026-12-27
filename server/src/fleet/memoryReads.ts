// An Admin reading, deleting or purging a person's memories, or a project's when not a member of it (#1403, SPEC 13.3 and 13.13, DECISIONS 82, PROJECT.md "An Admin Never Reads in Silence"). A read of a person's own
// memories is recorded first, on the person's `pmr:` thread, and the person is told in the console (Critical while it is live, Info after) and in each live reporter session, or from the record when none is live.
// A delete or a purge is kept with its words on the `mact:` thread of each person told. An Admin who is a member of a project is a maintainer: what they do there is logged and tells no one. Never any text: the Admin,
// the project and the reason the Admin typed. The time is injected.
import type { AdminReads, ReadMark } from './chatAdminReads.js';
import type { ChatViewer } from './chatTypes.js';
import { adminWho } from './credentialReplacements.js';
import { MEMORY_ACT_PREFIX, PERSON_MEMORY_PREFIX, WHY_WORDS, isMemoryAct, memoryActLine, memoryActWords, memoryReadWords, personMemoryShowsReason, personMemoryThread, personNameThread, isPersonNameThread, personOfMemoryThread } from './memoryReadWords.js';
import { PROJECT_READ_PREFIX, parseProjectThread, projectPhrase, readerWho } from './projectReadWords.js';
import { readSubject } from './chatAdminReads.js';
import type { ProjectReads } from './projectReads.js';
import type { MemoryActKindName, Storage } from '../storage/types.js';

export interface MemoryReadDeps {
  storage: Pick<Storage, 'people' | 'projects'>;
  reads: AdminReads;
  projectReads: ProjectReads;
  now: () => number;
  /** Open consoles read their notices again. */
  changed: () => void;
  /** The Admin log line; its text holds the Admin and whose, never any content. */
  log: (kind: string, detail: string, actor: string) => Promise<void>;
}

/** Whose memory it is: a person's own, or a project's. */
export type MemoryOwner = { kind: 'personal'; owner: { id: number; name: string } } | { kind: 'project'; project: { id: number; name: string } };

/** Who a read or a delete tells, and what they are shown, for the confirmation before it. Names and sentences only. */
export interface MemoryAudience {
  /** An Admin who is a member of the project is a maintainer: no one is told. For a person's own memories, an Admin reading their own: no one is told. */
  quiet: boolean;
  /** The people named in the confirmation, by id and name, never the Admin: at most 200, so a long list is not looked up one by one. */
  people: { id: number; name: string }[];
  /** Every person told, by id and never the Admin: a delete or a purge is owed to all of them, however many `people` names. */
  toldIds: number[];
  /** A project with no maintainer tells its members and the other Admins. */
  empty: boolean;
  /** How many live reporter sessions of those people show the callout now. */
  sessions: number;
  /** The words the console notice and the reporter callout use, after the Admin's name. */
  console: string;
  reporter: string;
}

/** One Admin read of a person's own memories, as that person's console draws it. */
export interface MemoryReadView {
  admin: string;
  startedAt: number;
  until: number;
  endedAt: number;
  severity: 'critical' | 'info';
  text: string;
  /** What closes an ended read: its thread, Admin and start. */
  thread: string;
}

/** One delete or purge by an Admin, as a person's console draws it. `reason` is what the Admin typed. */
export interface MemoryActView {
  id: string;
  kind: MemoryActKindName;
  admin: string;
  at: number;
  severity: 'critical';
  text: string;
  thread: string;
}

export class MemoryReads {
  constructor(private readonly d: MemoryReadDeps) {}

  /** The people a read or an act tells, from who they are now. `withReason` is a read of a flagged memory, which also shows why it was flagged (#1586): its words say so. */
  async audience(viewer: ChatViewer, target: MemoryOwner, withReason = false): Promise<MemoryAudience> {
    const why = withReason ? WHY_WORDS : '';
    const { reads, storage } = this.d;
    if (target.kind === 'personal') {
      const own = viewer.personId !== null && viewer.personId === target.owner.id;
      return {
        quiet: own, people: own ? [] : [target.owner], toldIds: own ? [] : [target.owner.id], empty: false, sessions: own ? 0 : reads.sessionsOf(target.owner.id).length,
        console: `${adminWho(viewer.actor)} ${memoryReadWords(personMemoryThread(target.owner.id, withReason), true)}`, reporter: `${adminWho(viewer.actor)} ${memoryReadWords(personMemoryThread(target.owner.id, withReason), true)}.`,
      };
    }
    const quiet = viewer.personId !== null && (await storage.projects.memberOf(target.project.id, viewer.personId));
    const told = quiet ? { people: [] as number[], empty: false } : await this.d.projectReads.told(target.project.id, viewer.personId);
    const people = (await Promise.all(told.people.slice(0, 200).map(async (id) => ({ id, name: (await storage.people.getPerson(id))?.name ?? '' })))).filter((p) => p.name !== '');
    return {
      quiet, people, toldIds: told.people, empty: told.empty, sessions: new Set(told.people.flatMap((id) => reads.sessionsOf(id))).size,
      console: `${adminWho(viewer.actor)} is reading ${target.project.name}’s memories${why}, not being a member`, reporter: `${adminWho(viewer.actor)} is reading ${target.project.name}’s memories${why}, not being a member.`,
    };
  }

  /** As `audience`, for the name of a memory of `target` shown to the Admin through a link (#1850): the words say a name was seen and no more. */
  async nameAudience(viewer: ChatViewer, target: MemoryOwner): Promise<MemoryAudience> {
    const a = await this.audience(viewer, target);
    const words = target.kind === 'personal'
      ? `${adminWho(viewer.actor)} ${memoryReadWords(personNameThread(target.owner.id), true)}`
      : `${readerWho(viewer.actor)} ${projectPhrase({ kind: 'memory-name' }, { project: target.project.name }, true)}`;
    return { ...a, console: words, reporter: `${words}.` };
  }

  /**
   * An Admin reads a person's own memories (the list, or one of them). Recorded first, so a read that cannot be recorded is not made: this rejects. A read of the Admin's own tells no one. `ping` keeps an open read live.
   * Writes the Admin log line once for each reading session. Returns how many live sessions of the person show it now.
   */
  async readPersonal(viewer: ChatViewer, owner: { id: number; name: string }, what: 'list' | 'memory' | 'request' | 'flagged-memory' | 'name', ping = false, mark?: ReadMark): Promise<number> {
    if (!viewer.admin || viewer.personId === null || viewer.personId === owner.id) return 0;
    // A flagged memory opened with the reason it was flagged for is a thread of its own (#1586), and so is a name seen through a link (#1850): the words, the notice and the record say so, and the record holds one row for it.
    const thread = what === 'name' ? personNameThread(owner.id) : personMemoryThread(owner.id, what === 'flagged-memory');
    const subject = readSubject('pmem', thread, memoryReadWords(thread, true), { names: [owner.name], ids: [owner.id] });
    const got = await this.d.reads.noteProject(viewer, subject, ping, mark);
    if (got.changed) this.d.changed();
    const did = {
      list: `read ${owner.name}’s memory list`, request: `opened a request of ${owner.name}’s`, memory: `opened a memory of ${owner.name}’s`, 'flagged-memory': `opened a memory of ${owner.name}’s${WHY_WORDS}`, name: `saw the name of a memory of ${owner.name}’s`,
    }[what];
    if (got.started && !ping) await this.d.log('memory_read', `${viewer.actor} ${did}`, viewer.actor);
    return this.d.reads.sessionsOf(owner.id).length;
  }

  /**
   * An Admin deleted or purged a memory: kept with its words for each person told, and the Admin log says it. An Admin who is a member of the project did it as a maintainer: the Admin log says it and no one is told.
   * Recorded before it returns, so the caller does the act only after this; a failure stops the act. Returns who was told.
   */
  async actOn(viewer: ChatViewer, kind: MemoryActKindName, target: MemoryOwner, reason: string): Promise<{ told: number; sessions: number }> {
    const audience = await this.audience(viewer, target);
    const words = memoryActWords(kind, reason, target.kind === 'project' ? target.project.name : undefined);
    const whose = target.kind === 'personal' ? `${target.owner.name}’s` : `${target.project.name}’s`;
    const what = kind === 'memory_deleted' ? 'deleted' : 'purged, for an exposed secret,';
    if (audience.quiet) {
      await this.d.log(`${target.kind === 'project' ? 'project_' : ''}${kind}`, `${viewer.actor} ${what} a memory of ${whose}${target.kind === 'project' ? ', as a maintainer' : ', their own'}. Reason: ${reason}`, viewer.actor);
      return { told: 0, sessions: 0 };
    }
    const sessions = await this.d.reads.memoryActOwed({ name: viewer.actor, id: viewer.personId }, audience.toldIds, kind, words);
    this.d.changed();
    await this.d.log(`${target.kind === 'project' ? 'project_' : ''}${kind}`, `${viewer.actor} ${what} a memory of ${whose}${target.kind === 'project' ? ', not being a member' : ''}${audience.empty ? ' (it has no maintainer, so its members and the other Admins are told)' : ''}. Reason: ${reason}`, viewer.actor);
    return { told: audience.toldIds.length, sessions };
  }

  /** A person's own memories that Admins are reading now, and those that ended and are not yet closed, for the lower-right notice. */
  async readsOf(personId: number): Promise<{ live: MemoryReadView[]; ended: MemoryReadView[] }> {
    const got = await this.d.reads.memoryReadsOf(personId);
    const view = (r: (typeof got.live)[number], live: boolean): MemoryReadView[] => (personOfMemoryThread(r.thread) === null ? [] : [{
      admin: r.admin, startedAt: r.startedAt, until: r.lastSeenAt + this.d.reads.liveMs, endedAt: r.lastSeenAt, severity: live ? 'critical' : 'info', thread: r.thread,
      text: `${adminWho(r.admin)} ${memoryReadWords(r.thread, live)}.`,
    }]);
    return { live: got.live.flatMap((r) => view(r, true)), ended: got.ended.flatMap((r) => view(r, false)) };
  }

  /** An Admin's deletes and purges the person has not closed yet, newest first. A delete is Critical until it is seen: it cannot be undone by the person for a purge. */
  async actViews(personId: number): Promise<MemoryActView[]> {
    return (await this.d.reads.memoryActsOf(personId)).map((r) => ({
      id: `${r.startedAt}:${r.admin}`, kind: r.kind as MemoryActKindName, admin: r.admin, at: r.startedAt, severity: 'critical', thread: r.thread, text: memoryActLine(adminWho(r.admin), r.detail!),
    }));
  }

  /** The person closes the notice of one read that ended, or of one delete or purge. True when it was theirs and unseen. */
  async seen(personId: number, thread: string, admin: string, startedAt: number): Promise<boolean> {
    if (personOfMemoryThread(thread) === null && !thread.startsWith('mact:')) return false;
    const n = await this.d.reads.seenRecord(personId, thread, admin, startedAt);
    if (n) this.d.changed();
    return n > 0;
  }

  /**
   * Every read, delete and purge on record, newest first, from the Admin's records of them (kept as every Admin record is): who, whose, when and the words. A project's read does not keep whom it told, so its `told` is
   * the project's maintainers now. A look at a session that was shown a project's memories is not here: it is a read of the session.
   */
  async recordRows(): Promise<RecordRow[]> {
    const { reads, storage } = this.d;
    const person = new Map<number, string>();
    const nameOf = async (id: number): Promise<string> => {
      if (!person.has(id)) person.set(id, (await storage.people.getPerson(id))?.name ?? 'someone');
      return person.get(id)!;
    };
    const out: RecordRow[] = [];
    for (const r of await reads.recordsUnder(PERSON_MEMORY_PREFIX)) {
      const id = personOfMemoryThread(r.thread);
      if (id === null || r.kind !== 'read') continue;
      const name = await nameOf(id);
      const did = isPersonNameThread(r.thread) ? `saw the name of one of ${name}’s memories` : `read ${name}’s memories${personMemoryShowsReason(r.thread) ? WHY_WORDS : ''}`;
      out.push({ what: 'read', scope: 'person', aboutId: id, about: name, admin: r.admin, at: r.startedAt, endedAt: r.lastSeenAt, text: `${adminWho(r.admin)} ${did}`, told: [name], toldMore: 0 });
    }
    const projects = new Map<number, string | null>();
    const maintainers = new Map<number, { names: string[]; more: number }>();
    for (const r of await reads.recordsUnder(PROJECT_READ_PREFIX)) {
      const p = parseProjectThread(r.thread);
      if (!p || p.what.kind === 'session' || r.kind !== 'read') continue;
      if (!projects.has(p.projectId)) projects.set(p.projectId, (await storage.projects.get(p.projectId))?.name ?? null);
      const name = projects.get(p.projectId)!;
      if (name === null) continue;
      if (!maintainers.has(p.projectId)) {
        const told = await this.d.projectReads.told(p.projectId, null);
        maintainers.set(p.projectId, { names: await Promise.all(told.people.slice(0, 5).map(nameOf)), more: Math.max(0, told.people.length - 5) });
      }
      const t = maintainers.get(p.projectId)!;
      out.push({ what: 'read', scope: 'project', aboutId: p.projectId, about: name, admin: r.admin, at: r.startedAt, endedAt: r.lastSeenAt, text: `${readerWho(r.admin)} ${projectPhrase(p.what.kind === 'search' ? { kind: 'search', query: '' } : p.what, { project: name }, false)}`, told: t.names, toldMore: t.more });
    }
    // One delete told to several people is one row on the thread of each, written within moments of each other: they are one line here.
    const acts: RecordRow[] = [];
    // Who each line already names, so two deletes told to the same person in a row (the words do not name the memory) stay two lines.
    const named = new Map<RecordRow, Set<number>>();
    for (const r of await reads.recordsUnder(MEMORY_ACT_PREFIX)) {
      const id = Number(r.thread.slice(MEMORY_ACT_PREFIX.length));
      if (!Number.isSafeInteger(id) || !isMemoryAct(r.kind) || !r.detail) continue;
      const told = await nameOf(id);
      const text = memoryActLine(adminWho(r.admin), r.detail);
      const same = acts.find((a) => a.admin === r.admin && a.text === text && Math.abs(a.at - r.startedAt) < 5_000 && !named.get(a)!.has(id));
      if (same) {
        named.get(same)!.add(id);
        if (same.told.length < 5) same.told.push(told);
        else same.toldMore++;
        continue;
      }
      const at = r.detail.indexOf(REASON_AT);
      // The scope is read from the words the code wrote, never from the reason the Admin typed after them.
      const words = at < 0 ? r.detail : r.detail.slice(0, at);
      const row: RecordRow = {
        what: r.kind === 'memory_purged' ? 'purge' : 'delete', scope: words.includes(', not being a member') ? 'project' : 'person', aboutId: id, about: told, admin: r.admin, at: r.startedAt, endedAt: r.startedAt,
        text, told: [told], toldMore: 0, ...(at < 0 ? {} : { reason: r.detail.slice(at + REASON_AT.length) }),
      };
      acts.push(row);
      named.set(row, new Set([id]));
    }
    return [...out, ...acts].sort((a, b) => b.at - a.at || a.admin.localeCompare(b.admin));
  }
}

/** One line of the record of what Admins did to memories: who, whose, when and the words, never any text. `reason` is what the Admin typed for a delete or a purge. */
export interface RecordRow {
  what: 'read' | 'delete' | 'purge';
  /** Whose: a person's own memories, or a project's. */
  scope: 'person' | 'project';
  /** The person or project id; for a delete told to people it is the first person told. */
  aboutId: number;
  about: string;
  admin: string;
  at: number;
  /** When the Admin last read, for a read; the same as `at` for a delete or a purge. */
  endedAt: number;
  /** The Admin and what they did, in the words the people were told. */
  text: string;
  /** Who was told (at most five names), and how many more. */
  told: string[];
  toldMore: number;
  reason?: string;
}

const REASON_AT = ' Reason: ';
